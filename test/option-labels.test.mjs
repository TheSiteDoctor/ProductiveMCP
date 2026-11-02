/**
 * Option names, label resolution, batch commit references and the duplicate
 * option report. Run with `npm test` (builds first).
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { getTask } from "../dist/tools/tasks.js";
import { createTasksBatch } from "../dist/tools/batch.js";
import { reportDuplicateCustomFieldOptions } from "../dist/tools/custom-fields.js";
import { CreateTasksBatchSchema } from "../dist/schemas/task.js";
import { resolveLabelOptionIds, resetOptionCaches } from "../dist/utils/option-labels.js";
import { resetTaskCustomFieldDefinitions } from "../dist/utils/task-custom-fields.js";
import { CUSTOM_FIELD_IDS } from "../dist/constants.js";

const LABELS = CUSTOM_FIELD_IDS.LABELS;
const REF = CUSTOM_FIELD_IDS.COMMIT_REFERENCE;

/**
 * Stand-in for ProductiveClient backed by an in-memory option store.
 * `options` maps field ID → [{ id, name, archived }].
 */
function fakeClient({ options = {}, tasks = {}, failOptionFetch = false, refFor } = {}) {
  const calls = [];
  let nextOptionId = 900000;
  let nextTaskId = 1000;
  const store = structuredClone(options);
  const taskJson = (task) => ({ data: task });
  return {
    calls,
    store,
    getOrgId: () => "1",
    async get(path, params = {}) {
      calls.push({ method: "GET", path, params });
      if (path === "/custom_field_options") {
        if (failOptionFetch) throw new Error("boom");
        const all = store[params["filter[custom_field_id]"]] ?? [];
        const size = params["page[size]"] ?? 200;
        const page = params["page[number]"] ?? 1;
        return {
          data: all.slice((page - 1) * size, page * size).map((o) => ({
            type: "custom_field_options",
            id: o.id,
            attributes: { name: o.name, archived_at: o.archived ? "2026-01-01" : null },
          })),
          meta: { total_count: all.length },
        };
      }
      if (path === "/custom_fields") return { data: [] };
      if (path === "/tasks") {
        const [key] = Object.keys(params).filter((k) => k.startsWith("filter[custom_fields]"));
        const id = params[key];
        return { data: [], meta: { total_count: id === "11" ? 4 : id === "12" ? 1 : 0 } };
      }
      const id = path.split("/").pop();
      const task = tasks[id];
      if (refFor && !task.attributes.custom_fields[REF]) task.attributes.custom_fields[REF] = refFor(id);
      return taskJson(task);
    },
    async post(path, body) {
      calls.push({ method: "POST", path, body });
      if (path === "/custom_field_options") {
        await new Promise((r) => setTimeout(r, 20)); // widen any race window
        const fieldId = body.data.relationships.custom_field.data.id;
        const option = { id: String(nextOptionId++), name: body.data.attributes.name, archived: false };
        (store[fieldId] ??= []).push(option);
        return { data: { type: "custom_field_options", id: option.id, attributes: { name: option.name } } };
      }
      const id = String(nextTaskId++);
      tasks[id] = { type: "tasks", id, attributes: { title: body.data.attributes.title, custom_fields: { ...(body.data.attributes.custom_fields ?? {}) } }, relationships: {} };
      return taskJson(structuredClone(tasks[id]));
    },
  };
}

const optionPosts = (client) =>
  client.calls.filter((c) => c.method === "POST" && c.path === "/custom_field_options");

beforeEach(() => {
  resetOptionCaches();
  resetTaskCustomFieldDefinitions();
});

const needsLabels = (t) => {
  if (!LABELS) t.skip("labels field not configured in productive.config.json");
  return !LABELS;
};

test("a label option created after startup renders by name, not Unknown", async (t) => {
  if (needsLabels(t)) return;
  const client = fakeClient({
    options: { [LABELS]: [{ id: "644567", name: "Roadmap-Package", archived: false }] },
    tasks: { "5": { type: "tasks", id: "5", attributes: { title: "T", custom_fields: { [LABELS]: ["644567"] } }, relationships: {} } },
  });
  const md = await getTask(client, { task_id: "5", response_format: "markdown" });
  assert.match(md, /Roadmap-Package/);
  assert.doesNotMatch(md, /Unknown \(/);
});

test("an option still missing after one refresh renders Unknown, and isn't refetched on every call", async (t) => {
  if (needsLabels(t)) return;
  const client = fakeClient({
    options: { [LABELS]: [] },
    tasks: { "5": { type: "tasks", id: "5", attributes: { title: "T", custom_fields: { [LABELS]: ["123"] } }, relationships: {} } },
  });
  const first = JSON.parse(await getTask(client, { task_id: "5", response_format: "json" }));
  await getTask(client, { task_id: "5", response_format: "json" });
  assert.deepEqual(first.labels, ["Unknown (123)"]);
  assert.equal(client.calls.filter((c) => c.path === "/custom_field_options").length, 1);
});

test("label IDs and Unknown placeholders are rejected before anything is created", async (t) => {
  if (needsLabels(t)) return;
  const client = fakeClient({ options: { [LABELS]: [] } });
  for (const bad of ["Unknown (478687)", "407641", "  620239 "]) {
    await assert.rejects(resolveLabelOptionIds(client, [bad]), /is not a label name/);
  }
  assert.equal(optionPosts(client).length, 0);
});

test("names match case-insensitively and trimmed; duplicates resolve to the lowest live ID", async (t) => {
  if (needsLabels(t)) return;
  const client = fakeClient({
    options: { [LABELS]: [
      { id: "30", name: "ready-for-agent", archived: false },
      { id: "10", name: "Ready-For-Agent", archived: true },
      { id: "20", name: "ready-for-agent ", archived: false },
    ] },
  });
  assert.deepEqual(await resolveLabelOptionIds(client, ["  READY-for-agent "]), ["20"]);
  assert.equal(optionPosts(client).length, 0);
});

test("concurrent calls for the same new label create exactly one option", async (t) => {
  if (needsLabels(t)) return;
  const client = fakeClient({ options: { [LABELS]: [] } });
  const results = await Promise.all([1, 2, 3].map(() => resolveLabelOptionIds(client, ["Brand New Label"])));
  assert.equal(optionPosts(client).length, 1);
  assert.equal(new Set(results.flat()).size, 1);
  assert.equal(results[0][0], client.store[LABELS][0].id, "uses the ID the API returns");
});

test("a label created by another process since our fetch is reused, not duplicated", async (t) => {
  if (needsLabels(t)) return;
  const client = fakeClient({ options: { [LABELS]: [] } });
  await resolveLabelOptionIds(client, ["warm"]); // fetch + create "warm"
  client.store[LABELS].push({ id: "777", name: "Made Elsewhere", archived: false });
  assert.deepEqual(await resolveLabelOptionIds(client, ["made elsewhere"]), ["777"]);
  assert.equal(optionPosts(client).length, 1, "only 'warm' was created");
});

test("if the options can't be fetched, nothing is created", async (t) => {
  if (needsLabels(t)) return;
  const client = fakeClient({ failOptionFetch: true });
  await assert.rejects(resolveLabelOptionIds(client, ["Anything"]));
  assert.equal(optionPosts(client).length, 0);
});

test("batch: waits for each commit reference and reports duplicates", async (t) => {
  if (!REF) {
    t.skip("commit reference field not configured");
    return;
  }
  // The automation hands out BW-1, BW-1, BW-2: a clash between the first two
  const refs = { "1000": "BW-1", "1001": "BW-1", "1002": "BW-2" };
  const client = fakeClient({ refFor: (id) => refs[id] });
  const args = CreateTasksBatchSchema.parse({
    project_id: "1",
    default_task_list_id: "1",
    tasks: [{ title: "A" }, { title: "B" }, { title: "C" }],
    response_format: "json",
  });
  const summary = JSON.parse(await createTasksBatch(client, args));

  assert.equal(summary.successful, 3);
  assert.equal(summary.commit_references.automation_detected, true);
  assert.deepEqual(summary.commit_references.duplicates, [{ commit_reference: "BW-1", task_ids: ["1000", "1001"] }]);
  // Each task was polled before the next was created
  const order = client.calls.filter((c) => c.method === "POST" || /^\/tasks\/\d+$/.test(c.path)).map((c) => c.method === "POST" ? "create" : "poll");
  assert.deepEqual(order, ["create", "poll", "create", "poll", "create", "poll"]);
});

test("duplicate report groups by name and counts tasks per option", async () => {
  const client = fakeClient({
    options: { "55": [
      { id: "11", name: "Bug", archived: false },
      { id: "12", name: "bug ", archived: true },
      { id: "13", name: "Feature", archived: false },
      { id: "14", name: "Unknown (99)", archived: true },
    ] },
  });
  const report = JSON.parse(await reportDuplicateCustomFieldOptions(client, { custom_field_id: "55", response_format: "json" }));
  assert.equal(report.duplicate_groups.length, 1);
  assert.deepEqual(report.duplicate_groups[0].options.map((o) => [o.id, o.task_count, o.used_for_new_tasks]), [["11", 4, true], ["12", 1, false]]);
  assert.deepEqual(report.placeholder_like_names.map((o) => o.id), ["14"]);
  assert.equal(client.calls.filter((c) => c.method === "POST").length, 0, "read-only");
});
