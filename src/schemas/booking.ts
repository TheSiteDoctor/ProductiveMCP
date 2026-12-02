/**
 * Booking-related Zod schemas
 *
 * Bookings are the resource planner (scheduling) entries: a person booked
 * against a budget service for a date range. Productive supports three
 * booking methods, and exactly one amount must be given:
 *
 * - hours_per_day  → booking_method_id 1, `time` (minutes per day)
 * - percentage     → booking_method_id 2, `percentage` (of daily capacity)
 * - total_hours    → booking_method_id 3, `total_time` (minutes over the range)
 */

import { z } from "zod";
import {
  ResponseFormatSchema,
  LimitSchema,
  OffsetSchema,
  ISO8601DateSchema,
} from "./common.js";

const amountFields = {
  hours_per_day: z.coerce
    .number()
    .positive("hours_per_day must be greater than 0")
    .max(24)
    .optional(),
  total_hours: z.coerce
    .number()
    .positive("total_hours must be greater than 0")
    .optional(),
  percentage: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .optional(),
};

type AmountArgs = {
  hours_per_day?: number;
  total_hours?: number;
  percentage?: number;
};

export function countAmounts(args: AmountArgs): number {
  return [args.hours_per_day, args.total_hours, args.percentage].filter(
    (v) => v !== undefined,
  ).length;
}

const ONE_AMOUNT =
  "Give exactly one of hours_per_day, total_hours or percentage";
const AT_MOST_ONE_AMOUNT =
  "Give at most one of hours_per_day, total_hours or percentage";

const dateOrder = (args: { started_on?: string; ended_on?: string }) =>
  !args.started_on || !args.ended_on || args.ended_on >= args.started_on;
const DATE_ORDER = {
  message: "ended_on must be on or after started_on",
  path: ["ended_on"],
};

/**
 * Schema for creating a booking on the resource planner.
 */
export const CreateBookingSchema = z
  .object({
    service_id: z.string().min(1, "Service ID is required"),
    person_id: z
      .string()
      .optional()
      .describe("Person to book. Defaults to the authenticated user."),
    task_id: z.string().optional(),
    started_on: ISO8601DateSchema,
    ended_on: ISO8601DateSchema.optional(),
    ...amountFields,
    tentative: z.boolean().default(false),
    note: z.string().max(5000).optional(),
    response_format: ResponseFormatSchema,
  })
  .strict()
  .refine((a) => countAmounts(a) === 1, ONE_AMOUNT)
  .refine(dateOrder, DATE_ORDER);

/**
 * Optional booking to create alongside a task (productive_create_task).
 *
 * Every field falls back to the task: service_id to the task's service_id,
 * person_id to its assignee, dates to its start/due dates (or today), and
 * the amount to its initial_estimate as total hours.
 */
export const TaskBookingSchema = z
  .object({
    service_id: z.string().optional(),
    person_id: z.string().optional(),
    started_on: ISO8601DateSchema.optional(),
    ended_on: ISO8601DateSchema.optional(),
    ...amountFields,
    tentative: z.boolean().default(false),
    note: z.string().max(5000).optional(),
  })
  .strict()
  .refine((a) => countAmounts(a) <= 1, AT_MOST_ONE_AMOUNT)
  .refine(dateOrder, DATE_ORDER);

/**
 * Schema for updating a booking. Giving an amount switches the booking
 * method to match it.
 */
export const UpdateBookingSchema = z
  .object({
    booking_id: z.string().min(1, "Booking ID is required"),
    started_on: ISO8601DateSchema.optional(),
    ended_on: ISO8601DateSchema.optional(),
    ...amountFields,
    tentative: z.boolean().optional(),
    note: z.string().max(5000).optional().nullable(),
    person_id: z.string().optional(),
    service_id: z.string().optional(),
    task_id: z.string().optional().nullable(),
    response_format: ResponseFormatSchema,
  })
  .strict()
  .refine((a) => countAmounts(a) <= 1, AT_MOST_ONE_AMOUNT)
  .refine(dateOrder, DATE_ORDER);

/**
 * Schema for deleting a booking. Irreversible.
 */
export const DeleteBookingSchema = z
  .object({
    booking_id: z.string().min(1, "Booking ID is required"),
    response_format: ResponseFormatSchema,
  })
  .strict();

/**
 * Schema for listing bookings. Defaults to the next 4 weeks.
 */
export const ListBookingsSchema = z
  .object({
    person_id: z.string().optional(),
    project_id: z.string().optional(),
    task_id: z.string().optional(),
    after: ISO8601DateSchema.optional().describe(
      "Only bookings ending on or after this date. Defaults to today.",
    ),
    before: ISO8601DateSchema.optional().describe(
      "Only bookings starting on or before this date. Defaults to 28 days from today.",
    ),
    tentative: z.boolean().optional(),
    booking_type: z.enum(["project", "absence"]).optional(),
    limit: LimitSchema,
    offset: OffsetSchema,
    response_format: ResponseFormatSchema,
  })
  .strict();
