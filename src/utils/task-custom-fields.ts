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
import { ensureOptionNames, optionName } from "./option-labels.js";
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
  /** 3 = select, 5 = multi-select */
  dataTypeId: number;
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

  const definitions = new Map<string, TaskCustomFieldDefinition>();
  for (const field of fields) {
    if (!field.attributes) continue;
    definitions.set(field.id, {
      name: field.attributes.name,
      dataTypeId: field.attributes.data_type_id,
    });
  }
  return definitions;
}

/**
 * Field names and types for tasks, fetched once per process (option names
 * live in option-labels.ts, which refreshes on a miss). A failed fetch is not
 * cached, so the next call retries.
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

  // Option names for select and multi-select values, refreshed on a miss
  const isSelect = (id: string) =>
    [3, 5].includes(definitions.get(id)?.dataTypeId ?? 0);
  const wanted = new Map<string, Set<string>>();
  for (const [id, value] of entries) {
    if (!isSelect(id)) continue;
    wanted.set(id, new Set((Array.isArray(value) ? value : [value]).map(String)));
  }
  await ensureOptionNames(client, wanted);

  return entries.map(([id, value]) => {
    const definition = definitions.get(id);
    const label = (v: unknown) =>
      isSelect(id)
        ? (optionName(id, String(v)) ?? `Unknown (${v})`)
        : String(v);
    return {
      id,
      name: definition?.name ?? `Custom field ${id}`,
      value: Array.isArray(value) ? value.map(label).join(", ") : label(value),
    };
  });
}
