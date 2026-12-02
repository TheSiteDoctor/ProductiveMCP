/**
 * Booking MCP tools — resource planner (scheduling) create / update /
 * delete / list.
 *
 * A booking puts a person on a budget service for a date range. Exactly one
 * amount sets the booking method: hours per day, percentage of capacity, or
 * total hours across the range. `tentative` maps to Productive's `draft`.
 */

import { z } from "zod";
import type { ProductiveClient } from "../client.js";
import type { JSONAPIResponse } from "../types.js";
import {
  formatResponse,
  truncateResponse,
  formatDuration,
  findIncluded,
  relatedId,
  personFullName,
} from "../utils/formatting.js";
import {
  CreateBookingSchema,
  UpdateBookingSchema,
  DeleteBookingSchema,
  ListBookingsSchema,
} from "../schemas/booking.js";
import { resolveCurrentPersonId } from "./timers.js";

const BOOKING_INCLUDE = "person,service,task";

export const BOOKING_METHODS = {
  HOURS_PER_DAY: 1,
  PERCENTAGE: 2,
  TOTAL_HOURS: 3,
} as const;

export interface BookingAmount {
  hours_per_day?: number;
  total_hours?: number;
  percentage?: number;
}

export interface BookingInput extends BookingAmount {
  person_id: string;
  service_id: string;
  task_id?: string;
  started_on: string;
  ended_on: string;
  tentative: boolean;
  note?: string;
}

export interface FormattedBooking {
  id: string;
  started_on: string;
  ended_on: string;
  method: "hours_per_day" | "percentage" | "total_hours" | "unknown";
  minutes_per_day: number | null;
  total_minutes: number | null;
  percentage: number | null;
  tentative: boolean;
  note: string | null;
  person_id: string | null;
  person_name: string | null;
  service_id: string | null;
  service_name: string | null;
  task_id: string | null;
  task_title: string | null;
  event_id: string | null;
}

/**
 * Map the single given amount to booking_method_id plus its attribute.
 * Returns an empty object when no amount is given.
 */
export function bookingAmountAttributes(
  amount: BookingAmount,
): Record<string, number> {
  if (amount.hours_per_day !== undefined) {
    return {
      booking_method_id: BOOKING_METHODS.HOURS_PER_DAY,
      time: Math.round(amount.hours_per_day * 60),
    };
  }
  if (amount.percentage !== undefined) {
    return {
      booking_method_id: BOOKING_METHODS.PERCENTAGE,
      percentage: amount.percentage,
    };
  }
  if (amount.total_hours !== undefined) {
    return {
      booking_method_id: BOOKING_METHODS.TOTAL_HOURS,
      total_time: Math.round(amount.total_hours * 60),
    };
  }
  return {};
}

export function buildCreateBookingPayload(input: BookingInput) {
  const attributes: Record<string, unknown> = {
    started_on: input.started_on,
    ended_on: input.ended_on,
    draft: input.tentative,
    ...bookingAmountAttributes(input),
  };
  if (input.note) attributes.note = input.note;

  const relationships: Record<string, unknown> = {
    person: { data: { type: "people", id: input.person_id } },
    service: { data: { type: "services", id: input.service_id } },
  };
  if (input.task_id) {
    relationships.task = { data: { type: "tasks", id: input.task_id } };
  }

  return { data: { type: "bookings", attributes, relationships } };
}

export function formatBooking(
  booking: {
    id: string;
    attributes?: Record<string, unknown>;
    relationships?: Record<string, unknown>;
  },
  included?: unknown[],
): FormattedBooking {
  const a = booking.attributes ?? {};
  const rels = booking.relationships;
  const personId = relatedId(rels, "person");
  const serviceId = relatedId(rels, "service");
  const taskId = relatedId(rels, "task");

  const person = personId ? findIncluded(included, "people", personId) : null;
  const service = serviceId
    ? findIncluded(included, "services", serviceId)
    : null;
  const task = taskId ? findIncluded(included, "tasks", taskId) : null;

  const methodId = a.booking_method_id as number | undefined;
  const method =
    methodId === BOOKING_METHODS.HOURS_PER_DAY
      ? "hours_per_day"
      : methodId === BOOKING_METHODS.PERCENTAGE
        ? "percentage"
        : methodId === BOOKING_METHODS.TOTAL_HOURS
          ? "total_hours"
          : "unknown";

  return {
    id: booking.id,
    started_on: a.started_on as string,
    ended_on: a.ended_on as string,
    method,
    minutes_per_day: (a.time as number | null | undefined) ?? null,
    total_minutes: (a.total_time as number | null | undefined) ?? null,
    percentage: (a.percentage as number | null | undefined) ?? null,
    tentative: Boolean(a.draft),
    note: (a.note as string | null | undefined) ?? null,
    person_id: personId,
    person_name: personFullName(person?.attributes),
    service_id: serviceId,
    service_name: (service?.attributes?.name as string | undefined) ?? null,
    task_id: taskId,
    task_title: (task?.attributes?.title as string | undefined) ?? null,
    event_id: relatedId(rels, "event"),
  };
}

function describeAmount(b: FormattedBooking): string {
  switch (b.method) {
    case "hours_per_day":
      return `${formatDuration(b.minutes_per_day)} per day`;
    case "percentage":
      return `${b.percentage ?? "?"}% of capacity`;
    case "total_hours":
      return `${formatDuration(b.total_minutes)} total`;
    default:
      return b.minutes_per_day !== null
        ? `${formatDuration(b.minutes_per_day)} per day`
        : "—";
  }
}

export function formatBookingMarkdown(b: FormattedBooking): string {
  const lines = [
    `## Booking ${b.id}${b.tentative ? " (tentative)" : ""}`,
    "",
    `- Person: ${b.person_name ?? b.person_id ?? "—"}`,
    `- Dates: ${b.started_on} → ${b.ended_on}`,
    `- Amount: ${describeAmount(b)}`,
  ];
  if (b.service_id) {
    lines.push(`- Service: ${b.service_name ?? b.service_id} (${b.service_id})`);
  }
  if (b.task_id) {
    lines.push(`- Task: ${b.task_title ?? b.task_id} (${b.task_id})`);
  }
  if (b.event_id) lines.push(`- Absence event: ${b.event_id}`);
  if (b.note) lines.push(`- Note: ${b.note}`);
  return lines.join("\n");
}

function formatBookingListMarkdown(
  bookings: FormattedBooking[],
  total: number | undefined,
  after: string,
  before: string,
): string {
  if (bookings.length === 0) {
    return `No bookings found between ${after} and ${before}.`;
  }
  const header = `# Bookings ${after} → ${before} (${bookings.length}${
    total !== undefined ? ` of ${total}` : ""
  })`;
  const rows = bookings.map((b) => {
    const what = b.task_title ?? b.service_name ?? (b.event_id ? "Absence" : "—");
    return `- **${b.id}** ${b.person_name ?? b.person_id ?? "—"}: ${b.started_on} → ${b.ended_on}, ${describeAmount(b)}, ${what}${b.tentative ? " (tentative)" : ""}`;
  });
  return [header, "", ...rows].join("\n");
}

function firstResource(response: JSONAPIResponse) {
  return (Array.isArray(response.data) ? response.data[0] : response.data) as {
    id: string;
    attributes?: Record<string, unknown>;
    relationships?: Record<string, unknown>;
  };
}

/**
 * POST a booking and return the formatted result. Shared by
 * productive_create_booking and productive_create_task's `booking` option.
 */
export async function postBooking(
  client: ProductiveClient,
  input: BookingInput,
): Promise<FormattedBooking> {
  const response = await client.post<JSONAPIResponse>(
    "/bookings",
    buildCreateBookingPayload(input),
    { include: BOOKING_INCLUDE },
  );
  return formatBooking(firstResource(response), response.included);
}

export async function createBooking(
  client: ProductiveClient,
  args: z.infer<typeof CreateBookingSchema>,
): Promise<string> {
  const personId = args.person_id ?? (await resolveCurrentPersonId(client));
  const booking = await postBooking(client, {
    person_id: personId,
    service_id: args.service_id,
    task_id: args.task_id,
    started_on: args.started_on,
    ended_on: args.ended_on ?? args.started_on,
    hours_per_day: args.hours_per_day,
    total_hours: args.total_hours,
    percentage: args.percentage,
    tentative: args.tentative,
    note: args.note,
  });

  const result = formatResponse(booking, args.response_format, () =>
    formatBookingMarkdown(booking),
  );
  return truncateResponse(result, args.response_format);
}

export async function updateBooking(
  client: ProductiveClient,
  args: z.infer<typeof UpdateBookingSchema>,
): Promise<string> {
  const attributes: Record<string, unknown> = {
    ...bookingAmountAttributes(args),
  };
  if (args.started_on !== undefined) attributes.started_on = args.started_on;
  if (args.ended_on !== undefined) attributes.ended_on = args.ended_on;
  if (args.tentative !== undefined) attributes.draft = args.tentative;
  if (args.note !== undefined) attributes.note = args.note;

  const relationships: Record<string, unknown> = {};
  if (args.person_id !== undefined) {
    relationships.person = { data: { type: "people", id: args.person_id } };
  }
  if (args.service_id !== undefined) {
    relationships.service = {
      data: { type: "services", id: args.service_id },
    };
  }
  if (args.task_id !== undefined) {
    relationships.task = {
      data: args.task_id ? { type: "tasks", id: args.task_id } : null,
    };
  }

  const data: Record<string, unknown> = {
    type: "bookings",
    id: args.booking_id,
  };
  if (Object.keys(attributes).length > 0) data.attributes = attributes;
  if (Object.keys(relationships).length > 0) data.relationships = relationships;
  if (!data.attributes && !data.relationships) {
    throw new Error("Nothing to update: give at least one field to change.");
  }

  const response = await client.patch<JSONAPIResponse>(
    `/bookings/${args.booking_id}`,
    { data },
    { include: BOOKING_INCLUDE },
  );
  const booking = formatBooking(firstResource(response), response.included);

  const result = formatResponse(booking, args.response_format, () =>
    formatBookingMarkdown(booking),
  );
  return truncateResponse(result, args.response_format);
}

export async function deleteBooking(
  client: ProductiveClient,
  args: z.infer<typeof DeleteBookingSchema>,
): Promise<string> {
  await client.delete<JSONAPIResponse>(`/bookings/${args.booking_id}`);
  if (args.response_format === "json") {
    return JSON.stringify(
      { deleted: true, booking_id: args.booking_id },
      null,
      2,
    );
  }
  return `Deleted booking ${args.booking_id}.`;
}

function isoDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export async function listBookings(
  client: ProductiveClient,
  args: z.infer<typeof ListBookingsSchema>,
): Promise<string> {
  const today = new Date();
  const inFourWeeks = new Date(today);
  inFourWeeks.setDate(today.getDate() + 28);
  const after = args.after ?? isoDate(today);
  const before = args.before ?? isoDate(inFourWeeks);

  const params: Record<string, unknown> = {
    "filter[after]": after,
    "filter[before]": before,
    // Without this the API leaves out tentative (draft) bookings.
    "filter[with_draft]": true,
    include: BOOKING_INCLUDE,
    "page[number]": Math.floor(args.offset / args.limit) + 1,
    "page[size]": args.limit,
  };
  if (args.person_id) params["filter[person_id]"] = args.person_id;
  if (args.project_id) params["filter[project_id]"] = args.project_id;
  if (args.task_id) params["filter[task_id]"] = args.task_id;
  if (args.booking_type) params["filter[booking_type]"] = args.booking_type;
  if (args.tentative !== undefined) {
    params["filter[draft]"] = args.tentative;
  }

  const response = await client.get<JSONAPIResponse>("/bookings", params);
  const items = Array.isArray(response.data) ? response.data : [response.data];
  const bookings = items
    .filter((item): item is NonNullable<typeof item> => !!item?.id)
    .map((item) =>
      formatBooking(
        item as Parameters<typeof formatBooking>[0],
        response.included,
      ),
    );
  const total = response.meta?.total_count;

  const result = formatResponse(
    { bookings, total, count: bookings.length, after, before },
    args.response_format,
    () => formatBookingListMarkdown(bookings, total, after, before),
  );
  return truncateResponse(result, args.response_format);
}
