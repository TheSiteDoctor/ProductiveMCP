/**
 * custom_fields on the task tools. Run with `npm test` (builds first).
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { updateTask, createTask } from "../dist/tools/tasks.js";
import { UpdateTaskSchema, CreateTaskSchema } from "../dist/schemas/task.js";
import { resetTaskCustomFieldDefinitions } from "../dist/utils/task-custom-fields.js";
import { CUSTOM_FIELD_IDS, PRIORITY_OPTIONS } from "../dist/constants.js";

const BALL_PARK = "346693"; // select
const BALL_PARK_GBP = "368336"; // number
const ONE_TO_THREE_DAYS = "578554";

// Stand-in for ProductiveClient: a task with existing custom fields, field
// definitions for label lookup, and a PATCH/POST that echoes what was sent.
function fakeClient(existing = { "158673": "357517", "160540": "BW-9324" }, { patchError } = {}) {
  const calls = [];
  const task = (custom_fields) => ({
    data: { type: "tasks", id: "1", attributes: { title: "T", custom_fields, closed: false }, relationships: {} },
  });
  return {
    calls,
    getOrgId: () => "1",
    async get(path) {
      if (path === "/custom_fields") {
        return {
          data: [
            { type: "custom_fields", id: BALL_PARK, attributes: { name: "Ball Park", data_type_id: 3 } },
            { type: "custom_fields", id: BALL_PARK_GBP, attributes: { name: "Ball Park (£)", data_type_id: 2 } },
          ],
        };
      }
      if (path === "/custom_field_options") {
        return { data: [{ type: "custom_field_options", id: ONE_TO_THREE_DAYS, attributes: { name: "1-3 Days", archived_at: null } }] };
      }
      return task(existing);
    },
    async patch(path, body) {
      calls.push({ path, body });
      if (patchError) throw patchError;
      return task(body.data.attributes.custom_fields);
    },
    async post(path, body) {
      calls.push({ path, body });
      return task(body.data.attributes.custom_fields);
    },
  };
}

const update = (client, args) =>
  updateTask(client, UpdateTaskSchema.parse({ task_id: "1", response_format: "json", ...args }));
const sentCustomFields = (client) => client.calls.at(-1).body.data.attributes.custom_fields;

beforeEach(() => resetTaskCustomFieldDefinitions());

test("single-select: sets the option and keeps the task's other fields", async () => {
  const client = fakeClient();
  const json = JSON.parse(await update(client, { custom_fields: { [BALL_PARK]: ONE_TO_THREE_DAYS } }));

  assert.deepEqual(sentCustomFields(client), {
    "158673": "357517",
    "160540": "BW-9324",
    [BALL_PARK]: ONE_TO_THREE_DAYS,
  });
  assert.deepEqual(json.other_custom_fields, [{ id: BALL_PARK, name: "Ball Park", value: "1-3 Days" }]);
});

test("number: sent as a number and shown by name", async () => {
  const client = fakeClient();
  const md = await update(client, { custom_fields: { [BALL_PARK_GBP]: 3000 }, response_format: "markdown" });

  assert.equal(sentCustomFields(client)[BALL_PARK_GBP], 3000);
  assert.match(md, /\*\*Ball Park \(£\)\*\*: 3000/);
});

test("null clears a field", async () => {
  const client = fakeClient({ "158673": "357517", [BALL_PARK]: ONE_TO_THREE_DAYS });
  const json = JSON.parse(await update(client, { custom_fields: { [BALL_PARK]: null } }));

  assert.deepEqual(sentCustomFields(client), { "158673": "357517", [BALL_PARK]: null });
  assert.equal(json.other_custom_fields, undefined);
});

test("an unknown field ID surfaces the API's 422 message unchanged", async () => {
  const apiMessage =
    "Validation failed. does not exist [custom_field_not_found] (at data/attributes/custom_fields.999999)";
  const client = fakeClient(undefined, { patchError: new Error(apiMessage) });

  await assert.rejects(update(client, { custom_fields: { "999999": "x" } }), { message: apiMessage });
});

test("a named param wins over custom_fields for the same field, with a warning", async (t) => {
  if (!CUSTOM_FIELD_IDS.PRIORITY || !PRIORITY_OPTIONS.High || !PRIORITY_OPTIONS.Low) {
    t.skip("priority not configured in productive.config.json");
    return;
  }
  const client = fakeClient();
  const md = await update(client, {
    priority: "High",
    custom_fields: { [CUSTOM_FIELD_IDS.PRIORITY]: PRIORITY_OPTIONS.Low, [BALL_PARK]: ONE_TO_THREE_DAYS },
    response_format: "markdown",
  });

  const sent = sentCustomFields(client);
  assert.equal(sent[CUSTOM_FIELD_IDS.PRIORITY], PRIORITY_OPTIONS.High);
  assert.equal(sent[BALL_PARK], ONE_TO_THREE_DAYS);
  assert.match(md, new RegExp(`Warning\\*\\*: custom_fields\\["${CUSTOM_FIELD_IDS.PRIORITY}"\\] was ignored`));
});

test("create: custom_fields are sent alongside the named params", async (t) => {
  if (!CUSTOM_FIELD_IDS.TASK_TYPE) {
    t.skip("task type not configured in productive.config.json");
    return;
  }
  const client = fakeClient();
  await createTask(
    client,
    CreateTaskSchema.parse({
      title: "T",
      project_id: "1",
      task_list_id: "1",
      custom_fields: { [BALL_PARK_GBP]: 3000 },
      response_format: "json",
    }),
  );
  const sent = client.calls.find((c) => c.path === "/tasks").body.data.attributes.custom_fields;
  assert.equal(sent[BALL_PARK_GBP], 3000);
  assert.ok(sent[CUSTOM_FIELD_IDS.TASK_TYPE], "default task_type still set");
});

test("schemas reject an invalid custom_fields value", () => {
  assert.equal(UpdateTaskSchema.safeParse({ task_id: "1", custom_fields: { [BALL_PARK]: { nested: 1 } } }).success, false);
  assert.equal(UpdateTaskSchema.safeParse({ task_id: "1", custom_fields: { [BALL_PARK]: [1, 2] } }).success, false);
});
