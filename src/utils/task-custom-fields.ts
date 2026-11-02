/**
 * Generic custom field support for tasks.
 *
 * The task tools set Task type, Priority and Labels through named params; the
 * optional `custom_fields` param sets any other field by ID. Productive treats
 * PATCH on custom_fields as a full replace of the hash (confirmed against a
 * scratch task: PATCH {"368336": 100} left only that field), so updates must
 * merge with the task's existing values.
 */

import type { z } from "zod";
import type { ProductiveClient } from "../client.js";
import type { CustomField, JSONAPIResponse } from "../types.js";
import { CUSTOM_FIELD_IDS } from "../constants.js";
import { fetchOptions } from "../tools/custom-fields.js";
import type { CustomFieldValuesSchema } from "../schemas/common.js";

export type CustomFieldValues = z.infer<typeof CustomFieldValuesSchema>;

const NAMED_FIELD_LABELS: Record<string, string> = {
  task_type: "Task type",
  priority: "Priority",
  labels: "Labels",
};

/**
 * Merge custom field values in priority order: `base` (the task's existing
 * values, on update), then `custom` (the custom_fields param), then `named`
 * (fields set by task_type / priority / labels). A named param wins over
 * custom_fields for the same field ID, and that conflict is reported. On
 * create, task_type and priority have defaults, so they always win.
 */
export function mergeTaskCustomFields(
  named: CustomFieldValues,
  custom: CustomFieldValues | undefined,
  base: CustomFieldValues = {},
  mode: "create" | "update" = "update",
): { merged: CustomFieldValues; warnings: string[] } {
  const warnings: string[] = [];
  const namedParamFor: Record<string, string> = {
    [CUSTOM_FIELD_IDS.TASK_TYPE]: "task_type",
    [CUSTOM_FIELD_IDS.PRIORITY]: "priority",
    [CUSTOM_FIELD_IDS.LABELS]: "labels",
  };

  for (const fieldId of Object.keys(custom ?? {})) {
    if (fieldId in named) {
      const param = namedParamFor[fieldId] ?? "a named param";
      const hasDefault =
        mode === "create" && (param === "task_type" || param === "priority");
      warnings.push(
        `custom_fields["${fieldId}"] was ignored: ${NAMED_FIELD_LABELS[param] ?? "this field"} is set by the ${param} param, which takes precedence${hasDefault ? ` (it has a default on create, so pass ${param} instead)` : ""}.`,
      );
    }
  }

  return { merged: { ...base, ...(custom ?? {}), ...named }, warnings };
}

// ---------------------------------------------------------------------------
// Field definitions (names and option labels), cached for the process lifetime
// ---------------------------------------------------------------------------

interface TaskCustomFieldDefinition {
  name: string;
  options: Map<string, string>;
}

let definitionsPromise: Promise<Map<string, TaskCustomFieldDefinition>> | null =
  null;

/** Field IDs the task tools already render under their own labels. */
function namedFieldIds(): Set<string> {
  return new Set(
    [
      CUSTOM_FIELD_IDS.TASK_TYPE,
      CUSTOM_FIELD_IDS.PRIORITY,
      CUSTOM_FIELD_IDS.LABELS,
      CUSTOM_FIELD_IDS.COMMIT_REFERENCE,
    ].filter(Boolean),
  );
}

async function loadDefinitions(
  client: ProductiveClient,
): Promise<Map<string, TaskCustomFieldDefinition>> {
  const response = await client.get<JSONAPIResponse>("/custom_fields", {
    "filter[customizable_type]": "tasks",
    "page[size]": 200,
  });
  const fields = (
    Array.isArray(response.data) ? response.data : [response.data]
  ).filter(Boolean) as CustomField[];

  const skip = namedFieldIds();
  const definitions = new Map<string, TaskCustomFieldDefinition>();
  for (const field of fields) {
    if (!field.attributes) continue;
    const options = new Map<string, string>();
    // Options for select (3) and multi-select (5) fields shown generically.
    // Named fields are skipped: Labels alone has hundreds of options.
    if (!skip.has(field.id) && [3, 5].includes(field.attributes.data_type_id)) {
      for (const option of await fetchOptions(client, field.id)) {
        options.set(option.id, option.name);
      }
    }
    definitions.set(field.id, { name: field.attributes.name, options });
  }
  return definitions;
}

/**
 * Field definitions for tasks, fetched once per process. A failed fetch is
 * not cached, so the next call retries.
 */
export function getTaskCustomFieldDefinitions(
  client: ProductiveClient,
): Promise<Map<string, TaskCustomFieldDefinition>> {
  if (!definitionsPromise) {
    definitionsPromise = loadDefinitions(client).catch((error) => {
      definitionsPromise = null;
      throw error;
    });
  }
  return definitionsPromise;
}

/** Test hook: forget cached definitions. */
export function resetTaskCustomFieldDefinitions(): void {
  definitionsPromise = null;
}

export interface DisplayCustomField {
  id: string;
  name: string;
  value: string;
}

/**
 * Describe the task's custom fields other than the four named ones, with
 * select option IDs resolved to their labels. Never throws: if definitions
 * can't be loaded, fields are shown by ID with raw values.
 */
export async function describeOtherTaskCustomFields(
  client: ProductiveClient,
  customFields: Record<string, unknown> | null | undefined,
): Promise<DisplayCustomField[]> {
  const skip = namedFieldIds();
  const entries = Object.entries(customFields ?? {}).filter(
    ([id, value]) =>
      !skip.has(id) &&
      value !== null &&
      value !== "" &&
      !(Array.isArray(value) && value.length === 0),
  );
  if (entries.length === 0) return [];

  let definitions = new Map<string, TaskCustomFieldDefinition>();
  try {
    definitions = await getTaskCustomFieldDefinitions(client);
  } catch {
    // Fall back to IDs and raw values
  }

  return entries.map(([id, value]) => {
    const definition = definitions.get(id);
    const label = (v: unknown) =>
      definition?.options.get(String(v)) ?? String(v);
    return {
      id,
      name: definition?.name ?? `Custom field ${id}`,
      value: Array.isArray(value) ? value.map(label).join(", ") : label(value),
    };
  });
}
