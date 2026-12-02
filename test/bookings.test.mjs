/**
 * Booking tests. Run with `npm test` (builds first).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createBooking, updateBooking, listBookings } from "../dist/tools/bookings.js";
import { createTask, taskBookingInput } from "../dist/tools/tasks.js";
import {
  CreateBookingSchema,
  UpdateBookingSchema,
  ListBookingsSchema,
} from "../dist/schemas/booking.js";
import { CreateTaskSchema } from "../dist/schemas/task.js";

// Stand-in for ProductiveClient that records POST/PATCH bodies.
function fakeClient({ failBookings = false } = {}) {
  const calls = [];
  return {
    calls,
    getOrgId: () => "1",
    async post(path, body) {
      calls.push({ method: "post", path, body });
      if (path === "/bookings" && failBookings) {
        throw new Error("[invalid] service is closed");
      }
      if (path === "/tasks") {
        return { data: { type: "tasks", id: "900", attributes: { title: body.data.attributes.title } } };
      }
      return { data: { type: path.slice(1), id: "700", attributes: body.data.attributes, relationships: body.data.relationships } };
    },
    async patch(path, body) {
      calls.push({ method: "patch", path, body });
      return { data: { type: "bookings", id: "700", attributes: body.data.attributes ?? {} } };
    },
    async get() {
      return { data: [] };
    },
  };
}

const baseTask = {
  title: "Build header",
  project_id: "1",
  task_list_id: "2",
  task_type: "Task",
  priority: "Medium",
};

test("create_booking maps each amount to its booking method", async () => {
  const cases = [
    [{ hours_per_day: 2.5 }, { booking_method_id: 1, time: 150 }],
    [{ percentage: 50 }, { booking_method_id: 2, percentage: 50 }],
    [{ total_hours: 12 }, { booking_method_id: 3, total_time: 720 }],
  ];
  for (const [amount, expected] of cases) {
    const client = fakeClient();
    const args = CreateBookingSchema.parse({
      service_id: "10",
      person_id: "20",
      task_id: "30",
      started_on: "2026-12-07",
      ...amount,
    });
    await createBooking(client, args);
    const { attributes, relationships } = client.calls[0].body.data;
    assert.deepEqual(attributes, {
      started_on: "2026-12-07",
      ended_on: "2026-12-07",
      draft: false,
      ...expected,
    });
    assert.deepEqual(relationships, {
      person: { data: { type: "people", id: "20" } },
      service: { data: { type: "services", id: "10" } },
      task: { data: { type: "tasks", id: "30" } },
    });
  }
});

test("create_booking needs exactly one amount and ordered dates", () => {
  const base = { service_id: "10", started_on: "2026-12-07" };
  assert.equal(CreateBookingSchema.safeParse(base).success, false);
  assert.equal(CreateBookingSchema.safeParse({ ...base, total_hours: 1, percentage: 10 }).success, false);
  assert.equal(CreateBookingSchema.safeParse({ ...base, total_hours: 1, ended_on: "2026-12-01" }).success, false);
});

test("update_booking sends only changed fields and can unlink the task", async () => {
  const client = fakeClient();
  await updateBooking(client, UpdateBookingSchema.parse({ booking_id: "700", tentative: true, task_id: null }));
  assert.deepEqual(client.calls[0].body.data, {
    type: "bookings",
    id: "700",
    attributes: { draft: true },
    relationships: { task: { data: null } },
  });
});

test("list_bookings asks for tentative bookings too", async () => {
  const calls = [];
  const client = { async get(path, params) { calls.push(params); return { data: [] }; } };
  await listBookings(client, ListBookingsSchema.parse({}));
  assert.equal(calls[0]["filter[with_draft]"], true);
  assert.equal("filter[draft]" in calls[0], false);
});

test("create_task booking falls back to the task's fields", () => {
  const args = CreateTaskSchema.parse({
    ...baseTask,
    assignee_id: "20",
    service_id: "10",
    start_date: "2026-12-07",
    due_date: "2026-12-09",
    initial_estimate: 360,
    booking: {},
  });
  assert.deepEqual(taskBookingInput(args, args.booking, "900"), {
    person_id: "20",
    service_id: "10",
    task_id: "900",
    started_on: "2026-12-07",
    ended_on: "2026-12-09",
    hours_per_day: undefined,
    percentage: undefined,
    total_hours: 6,
    tentative: false,
    note: undefined,
  });
});

test("create_task booking with no dates starts today", () => {
  const args = CreateTaskSchema.parse({
    ...baseTask,
    assignee_id: "20",
    service_id: "10",
    booking: { hours_per_day: 4 },
  });
  const input = taskBookingInput(args, args.booking, "900", "2026-12-02");
  assert.equal(input.started_on, "2026-12-02");
  assert.equal(input.ended_on, "2026-12-02");
});

test("create_task rejects a booking it cannot complete before creating anything", () => {
  const result = CreateTaskSchema.safeParse({ ...baseTask, booking: {} });
  assert.equal(result.success, false);
  const paths = result.error.issues.map((i) => i.path.join("."));
  assert.ok(paths.includes("booking.service_id"));
  assert.ok(paths.includes("booking.person_id"));
  assert.ok(paths.includes("booking"));
});

test("create_task links the service and books the new task", async () => {
  const client = fakeClient();
  const args = CreateTaskSchema.parse({
    ...baseTask,
    assignee_id: "20",
    service_id: "10",
    booking: { total_hours: 3, tentative: true },
    response_format: "json",
  });
  const out = JSON.parse(await createTask(client, args));

  const taskCall = client.calls.find((c) => c.path === "/tasks");
  assert.deepEqual(taskCall.body.data.relationships.service, { data: { type: "services", id: "10" } });
  const bookingCall = client.calls.find((c) => c.path === "/bookings");
  assert.deepEqual(bookingCall.body.data.relationships.task, { data: { type: "tasks", id: "900" } });
  assert.equal(bookingCall.body.data.attributes.draft, true);
  assert.equal(out.booking.id, "700");
});

test("create_task reports a failed booking instead of throwing", async () => {
  const client = fakeClient({ failBookings: true });
  const args = CreateTaskSchema.parse({
    ...baseTask,
    assignee_id: "20",
    service_id: "10",
    booking: { total_hours: 3 },
  });
  const md = await createTask(client, args);
  assert.match(md, /booking it on the resource planner failed/);
  assert.match(md, /service is closed/);
});

test("create_task without booking makes no booking call", async () => {
  const client = fakeClient();
  await createTask(client, CreateTaskSchema.parse(baseTask));
  assert.equal(client.calls.some((c) => c.path === "/bookings"), false);
});
