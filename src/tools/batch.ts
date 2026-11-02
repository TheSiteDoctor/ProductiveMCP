/**
 * Batch task creation tool
 */

import { z } from "zod";
import type { ProductiveClient } from "../client.js";
import type {
  JSONAPIResponse,
  Task,
  CreateTaskPayload,
  BatchTaskResult,
  BatchOperationSummary,
} from "../types.js";
import {
  formatTask,
  formatBatchSummaryMarkdown,
  formatResponse,
  truncateResponse,
  markdownToHtml,
} from "../utils/formatting.js";
import { CreateTasksBatchSchema } from "../schemas/task.js";
import {
  resolveLabelOptionIds,
  resolveWorkflowStatusIdForProject,
} from "./tasks.js";
import {
  CUSTOM_FIELD_IDS,
  TASK_TYPE_OPTIONS,
  PRIORITY_OPTIONS,
} from "../constants.js";
import { mergeTaskCustomFields } from "../utils/task-custom-fields.js";
import { primeTaskOptionNames } from "../utils/option-labels.js";

// Some projects stamp a Commit reference (and a "[REF]" title prefix) on new
// tasks through an asynchronous automation that reads a shared counter. Tasks
// created back to back can read the same value, so each create waits for its
// reference before the next one starts.
const COMMIT_REFERENCE_WAIT_MS = 10_000;
const COMMIT_REFERENCE_POLL_MS = 1_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function commitReferenceOf(task: Task | undefined): string | null {
  const value =
    task?.attributes?.custom_fields?.[CUSTOM_FIELD_IDS.COMMIT_REFERENCE];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * Poll a new task until it has a Commit reference or the wait runs out.
 * Returns the latest copy of the task either way.
 */
async function waitForCommitReference(
  client: ProductiveClient,
  task: Task,
): Promise<Task> {
  let latest = task;
  const deadline = Date.now() + COMMIT_REFERENCE_WAIT_MS;
  while (!commitReferenceOf(latest) && Date.now() < deadline) {
    await sleep(COMMIT_REFERENCE_POLL_MS);
    const response = await client.get<JSONAPIResponse>(`/tasks/${task.id}`);
    latest = (
      Array.isArray(response.data) ? response.data[0] : response.data
    ) as Task;
  }
  return latest;
}

/**
 * Create multiple tasks in batch
 */
export async function createTasksBatch(
  client: ProductiveClient,
  args: z.infer<typeof CreateTasksBatchSchema>,
): Promise<string> {
  const results: BatchTaskResult[] = [];
  let successful = 0;
  let failed = 0;

  console.error(`Starting batch creation of ${args.tasks.length} tasks...`);

  // Wait for references only when the field is configured. If the first task
  // gets none within the wait, assume this project has no automation.
  let waitForReferences = !!CUSTOM_FIELD_IDS.COMMIT_REFERENCE;
  let automationDetected = false;

  for (let i = 0; i < args.tasks.length; i++) {
    const taskInput = args.tasks[i];

    try {
      // Build task payload
      const payload: CreateTaskPayload = {
        data: {
          type: "tasks",
          attributes: {
            title: taskInput.title,
          },
          relationships: {
            project: {
              data: {
                type: "projects",
                id: args.project_id,
              },
            },
          },
        },
      };

      // Add optional attributes
      // Convert Markdown to HTML for description (Productive expects HTML)
      if (taskInput.description) {
        payload.data.attributes.description = markdownToHtml(
          taskInput.description,
        );
      }
      if (taskInput.due_date) {
        payload.data.attributes.due_date = taskInput.due_date;
      }
      if (taskInput.start_date) {
        payload.data.attributes.start_date = taskInput.start_date;
      }
      if (taskInput.initial_estimate !== undefined) {
        payload.data.attributes.initial_estimate = taskInput.initial_estimate;
      }

      // Add optional workflow status relationship
      if (taskInput.workflow_status && payload.data.relationships) {
        // Throws on an unknown status; the surrounding try/catch records it as
        // this task's failure and the batch continues with the rest.
        payload.data.relationships.workflow_status = {
          data: {
            type: "workflow_statuses",
            id: await resolveWorkflowStatusIdForProject(
              client,
              args.project_id,
              taskInput.workflow_status,
            ),
          },
        };
      }

      // Add custom fields (task_type, priority, labels)
      const customFields: Record<string, string | string[]> = {};

      // task_type has a default from schema, so it will always be present
      const taskTypeOptionId = TASK_TYPE_OPTIONS[taskInput.task_type];
      if (taskTypeOptionId) {
        customFields[CUSTOM_FIELD_IDS.TASK_TYPE] = taskTypeOptionId;
      }

      // priority has a default from schema, so it will always be present
      const priorityOptionId = PRIORITY_OPTIONS[taskInput.priority];
      if (priorityOptionId) {
        customFields[CUSTOM_FIELD_IDS.PRIORITY] = priorityOptionId;
      }

      // labels are optional per task
      if (
        taskInput.labels &&
        taskInput.labels.length > 0 &&
        CUSTOM_FIELD_IDS.LABELS
      ) {
        const labelOptionIds = await resolveLabelOptionIds(
          client,
          taskInput.labels,
        );
        if (labelOptionIds.length > 0) {
          customFields[CUSTOM_FIELD_IDS.LABELS] = labelOptionIds;
        }
      }

      const { merged: mergedCustomFields, warnings } = mergeTaskCustomFields(
        customFields,
        taskInput.custom_fields,
        {},
        "create",
      );
      if (Object.keys(mergedCustomFields).length > 0) {
        payload.data.attributes.custom_fields = mergedCustomFields;
      }

      // Determine task list ID (individual overrides default)
      const taskListId = taskInput.task_list_id || args.default_task_list_id;
      if (taskListId && payload.data.relationships) {
        payload.data.relationships.task_list = {
          data: {
            type: "task_lists",
            id: taskListId,
          },
        };
      }

      // Determine assignee ID (individual overrides default)
      const assigneeId = taskInput.assignee_id || args.default_assignee_id;
      if (assigneeId && payload.data.relationships) {
        payload.data.relationships.assignee = {
          data: {
            type: "people",
            id: assigneeId,
          },
        };
      }

      // Create the task, then wait for its commit reference before the next
      const response = await client.post<JSONAPIResponse>("/tasks", payload);
      let taskData = (
        Array.isArray(response.data) ? response.data[0] : response.data
      ) as Task;
      if (waitForReferences) {
        taskData = await waitForCommitReference(client, taskData);
        if (commitReferenceOf(taskData)) {
          automationDetected = true;
        } else if (!automationDetected) {
          waitForReferences = false;
          console.error(
            "No commit reference appeared within 10s; not waiting for the rest of the batch.",
          );
        }
      }
      await primeTaskOptionNames(client, [taskData]);
      const task = formatTask(
        taskData as Task,
        client.getOrgId(),
        response.included,
      );

      results.push({
        success: true,
        task,
        ...(warnings.length > 0 ? { warnings } : {}),
        index: i,
        title: taskInput.title,
      });

      successful++;
      console.error(
        `✓ Created task ${i + 1}/${args.tasks.length}: ${taskInput.title}`,
      );
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : "Unknown error";

      results.push({
        success: false,
        error: errorMessage,
        index: i,
        title: taskInput.title,
      });

      failed++;
      console.error(
        `✗ Failed task ${i + 1}/${args.tasks.length}: ${taskInput.title} - ${errorMessage}`,
      );

      // Continue with remaining tasks even if one fails
    }
  }

  // Check the new tasks for clashing references
  const created = results.filter((r) => r.success && r.task);
  const byReference = new Map<string, string[]>();
  for (const result of created) {
    const ref = result.task!.commit_reference;
    if (ref) byReference.set(ref, [...(byReference.get(ref) ?? []), result.task!.id]);
  }
  const duplicates = [...byReference]
    .filter(([, ids]) => ids.length > 1)
    .map(([commit_reference, task_ids]) => ({ commit_reference, task_ids }));

  const summary: BatchOperationSummary = {
    total: args.tasks.length,
    successful,
    failed,
    results,
    ...(CUSTOM_FIELD_IDS.COMMIT_REFERENCE && created.length > 0
      ? {
          commit_references: {
            automation_detected: automationDetected,
            duplicates,
            missing_task_ids: automationDetected
              ? created
                  .filter((r) => !r.task!.commit_reference)
                  .map((r) => r.task!.id)
              : [],
          },
        }
      : {}),
  };

  console.error(
    `Batch creation complete: ${successful} successful, ${failed} failed`,
  );

  const result = formatResponse(summary, args.response_format, () =>
    formatBatchSummaryMarkdown(summary),
  );

  return truncateResponse(result, args.response_format);
}
