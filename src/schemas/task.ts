/**
 * Task-related Zod schemas
 */

import { z } from "zod";
import {
  ResponseFormatSchema,
  LimitSchema,
  OffsetSchema,
  ISO8601DateSchema,
  OptionalISO8601DateSchema,
} from "./common.js";
import { TASK_TYPES, PRIORITIES } from "../constants.js";
import { TodoItemSchema } from "./todo.js";
import { TaskBookingSchema, countAmounts } from "./booking.js";

/**
 * Schema for creating a single task
 */
export const CreateTaskSchema = z
  .object({
    title: z
      .string()
      .min(1, "Title is required")
      .max(200, "Title must be 200 characters or less"),
    description: z
      .string()
      .max(10000, "Description must be 10000 characters or less")
      .optional(),
    project_id: z.string().min(1, "Project ID is required"),
    task_list_id: z.string().min(1, "Task list ID is required"),
    assignee_id: z.string().optional(),
    due_date: ISO8601DateSchema.optional(),
    start_date: ISO8601DateSchema.optional(),
    initial_estimate: z.coerce
      .number()
      .int()
      .min(0, "Initial estimate must be a positive number")
      .optional(),
    task_type: z.enum(TASK_TYPES).default("Task"),
    priority: z.enum(PRIORITIES).default("Medium"),
    workflow_status: z.string().optional(),
    labels: z.array(z.string()).optional(),
    parent_task_id: z.string().optional(),
    service_id: z.string().optional(),
    todos: z.array(TodoItemSchema).optional(),
    booking: TaskBookingSchema.optional(),
    response_format: ResponseFormatSchema,
  })
  .strict()
  .superRefine((args, ctx) => {
    // Check the booking can be completed before anything is created.
    const b = args.booking;
    if (!b) return;
    if (!b.service_id && !args.service_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["booking", "service_id"],
        message:
          "booking needs a service: set booking.service_id or the task's service_id",
      });
    }
    if (!b.person_id && !args.assignee_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["booking", "person_id"],
        message:
          "booking needs a person: set booking.person_id or the task's assignee_id",
      });
    }
    if (countAmounts(b) === 0 && !args.initial_estimate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["booking"],
        message:
          "booking needs an amount: set booking.hours_per_day, booking.total_hours or booking.percentage, or the task's initial_estimate",
      });
    }
    const start = b.started_on ?? args.start_date;
    const end = b.ended_on ?? args.due_date;
    if (start && end && end < start) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["booking", "ended_on"],
        message: `booking would end (${end}) before it starts (${start})`,
      });
    }
  });

/**
 * Schema for creating a milestone
 */
export const CreateMilestoneSchema = z
  .object({
    title: z
      .string()
      .min(1, "Title is required")
      .max(200, "Title must be 200 characters or less"),
    description: z
      .string()
      .max(10000, "Description must be 10000 characters or less")
      .optional(),
    project_id: z.string().min(1, "Project ID is required"),
    task_list_id: z.string().min(1, "Task list ID is required"),
    assignee_id: z.string().optional(),
    due_date: ISO8601DateSchema.optional(),
    start_date: ISO8601DateSchema.optional(),
    workflow_status: z.string().optional(),
    response_format: ResponseFormatSchema,
  })
  .strict();

/**
 * Schema for searching tasks
 */
export const SearchTasksSchema = z
  .object({
    query: z.string().optional(),
    commit_reference: z.string().optional(),
    project_id: z.string().optional(),
    assignee_id: z.string().optional(),
    task_list_id: z.string().optional(),
    closed: z.boolean().optional(),
    created_after: ISO8601DateSchema.optional(),
    created_before: ISO8601DateSchema.optional(),
    updated_after: ISO8601DateSchema.optional(),
    milestone_only: z.boolean().optional(),
    sort: z
      .enum([
        "created_at",
        "-created_at",
        "updated_at",
        "-updated_at",
        "due_date",
        "-due_date",
        "number",
        "-number",
        "title",
        "-title",
      ])
      .optional(),
    limit: LimitSchema,
    offset: OffsetSchema,
    response_format: ResponseFormatSchema,
  })
  .strict();

/**
 * Schema for getting a task
 */
export const GetTaskSchema = z
  .object({
    task_id: z.string().min(1, "Task ID is required"),
    response_format: ResponseFormatSchema,
  })
  .strict();

/**
 * Schema for updating a task
 */
export const UpdateTaskSchema = z
  .object({
    task_id: z.string().min(1, "Task ID is required"),
    title: z
      .string()
      .min(1, "Title must not be empty")
      .max(200, "Title must be 200 characters or less")
      .optional(),
    description: z
      .string()
      .max(10000, "Description must be 10000 characters or less")
      .optional()
      .nullable(),
    due_date: OptionalISO8601DateSchema,
    start_date: OptionalISO8601DateSchema,
    closed: z.boolean().optional(),
    assignee_id: z.string().optional().nullable(),
    estimate_minutes: z.coerce.number().int().min(0).optional(),
    priority: z.enum(PRIORITIES).optional(),
    task_type: z.enum(TASK_TYPES).optional(),
    workflow_status: z.string().optional(),
    task_list_id: z.string().optional(),
    parent_task_id: z.string().optional().nullable(),
    labels: z.array(z.string()).optional(),
    response_format: ResponseFormatSchema,
  })
  .strict();

/**
 * Schema for a single task in batch creation
 */
export const BatchTaskItemSchema = z
  .object({
    title: z
      .string()
      .min(1, "Title is required")
      .max(200, "Title must be 200 characters or less"),
    description: z
      .string()
      .max(10000, "Description must be 10000 characters or less")
      .optional(),
    due_date: ISO8601DateSchema.optional(),
    start_date: ISO8601DateSchema.optional(),
    initial_estimate: z.coerce
      .number()
      .int()
      .min(0, "Initial estimate must be a positive number")
      .optional(),
    task_list_id: z.string().optional(),
    assignee_id: z.string().optional(),
    task_type: z.enum(TASK_TYPES).default("Task"),
    priority: z.enum(PRIORITIES).default("Medium"),
    workflow_status: z.string().optional(),
    labels: z.array(z.string()).optional(),
  })
  .strict();

/**
 * Schema for "list my open tasks due today or earlier" — the headline view
 * for the time tracker. Uses the authenticated user (resolved from
 * PRODUCTIVE_PERSON_ID env or `/people/me`) and groups results into Today
 * vs Overdue.
 */
export const ListMyTasksDueTodaySchema = z
  .object({
    include_overdue: z.boolean().default(true),
    person_id: z
      .string()
      .optional()
      .describe(
        "Person whose tasks to fetch. Defaults to the authenticated user.",
      ),
    limit: z.coerce.number().int().min(1).max(100).default(100),
    response_format: ResponseFormatSchema,
  })
  .strict();

/**
 * Schema for batch task creation
 */
export const CreateTasksBatchSchema = z
  .object({
    tasks: z.array(BatchTaskItemSchema).min(1, "At least one task is required"),
    project_id: z.string().min(1, "Project ID is required"),
    default_task_list_id: z.string().optional(),
    default_assignee_id: z.string().optional(),
    response_format: ResponseFormatSchema,
  })
  .strict();
