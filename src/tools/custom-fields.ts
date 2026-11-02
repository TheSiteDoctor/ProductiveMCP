/**
 * Custom field MCP tools — discovery for create/update payloads.
 */

import { z } from "zod";
import type { ProductiveClient } from "../client.js";
import type {
  JSONAPIResponse,
  CustomField,
  CustomFieldAttributes,
  CustomFieldOption,
  CustomFieldOptionAttributes,
  FormattedCustomField,
  FormattedCustomFieldOption,
} from "../types.js";
import {
  ListCustomFieldsSchema,
  ReportDuplicateCustomFieldOptionsSchema,
} from "../schemas/custom-field.js";
import { fetchFieldOptions, type FieldOption } from "../utils/option-labels.js";
import { formatResponse, truncateResponse } from "../utils/formatting.js";

// Productive's data_type_id → human label. Sourced from observed values in
// the live API. Unknown IDs fall back to `"unknown(<id>)"` so the caller can
// still see something meaningful.
const DATA_TYPE_LABELS: Record<number, string> = {
  1: "text",
  2: "number",
  3: "select",
  4: "date",
  5: "multi_select",
  6: "url",
  7: "email",
  8: "currency",
  9: "person",
  10: "attachment",
  11: "boolean",
};

function dataTypeLabel(id: number): string {
  return DATA_TYPE_LABELS[id] ?? `unknown(${id})`;
}

function formatOption(option: CustomFieldOption): FormattedCustomFieldOption {
  const attrs = option.attributes as CustomFieldOptionAttributes;
  return {
    id: option.id,
    name: attrs.name,
    archived: attrs.archived_at !== null,
  };
}

function formatCustomField(
  field: CustomField,
  options: FormattedCustomFieldOption[] | null,
): FormattedCustomField {
  const attrs = field.attributes as CustomFieldAttributes;
  return {
    id: field.id,
    name: attrs.name,
    description: attrs.description,
    data_type_id: attrs.data_type_id,
    data_type: dataTypeLabel(attrs.data_type_id),
    customizable_type: attrs.customizable_type,
    required: attrs.required,
    archived: attrs.archived_at !== null,
    position: attrs.position,
    options,
  };
}

function formatCustomFieldsMarkdown(
  fields: FormattedCustomField[],
  total?: number,
): string {
  if (fields.length === 0) {
    return "No custom fields found.";
  }
  const lines = ["# Custom Fields", ""];
  if (total !== undefined) {
    lines.push(`**Total**: ${total} custom fields`, "");
  }
  for (const f of fields) {
    const reqBadge = f.required ? " ⚠️ REQUIRED" : "";
    const archBadge = f.archived ? " _(archived)_" : "";
    lines.push(`## ${f.name}${reqBadge}${archBadge}`);
    lines.push(`- ID: \`${f.id}\``);
    lines.push(`- Type: ${f.data_type} (data_type_id=${f.data_type_id})`);
    lines.push(`- Attached to: \`${f.customizable_type}\``);
    if (f.description) lines.push(`- Description: ${f.description}`);
    if (f.options && f.options.length > 0) {
      lines.push("- Options:");
      for (const opt of f.options) {
        const archived = opt.archived ? " _(archived)_" : "";
        lines.push(`  - \`${opt.id}\` — ${opt.name}${archived}`);
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}

/**
 * Fetch options for select / multi-select custom fields.
 */
async function fetchOptions(
  client: ProductiveClient,
  customFieldId: string,
): Promise<FormattedCustomFieldOption[]> {
  // /custom_field_options doesn't accept a sort param; the API returns options
  // in position order natively.
  const response = await client.get<JSONAPIResponse>("/custom_field_options", {
    "filter[custom_field_id]": customFieldId,
    "page[size]": 200,
  });
  const items = Array.isArray(response.data) ? response.data : [response.data];
  return items
    .filter((item) => item !== null)
    .map((opt) => formatOption(opt as CustomFieldOption));
}

export async function listCustomFields(
  client: ProductiveClient,
  args: z.infer<typeof ListCustomFieldsSchema>,
): Promise<string> {
  const pageNumber = Math.floor(args.offset / args.limit) + 1;

  const params: Record<string, unknown> = {
    "page[number]": pageNumber,
    "page[size]": args.limit,
  };
  if (args.customizable_type) {
    params["filter[customizable_type]"] = args.customizable_type;
  }

  const response = await client.get<JSONAPIResponse>("/custom_fields", params);

  const rawFields = (
    Array.isArray(response.data) ? response.data : [response.data]
  ).filter((item) => item !== null) as CustomField[];

  // Filter archived unless requested.
  const visibleFields = args.include_archived
    ? rawFields
    : rawFields.filter(
        (f) => (f.attributes as CustomFieldAttributes).archived_at === null,
      );

  // For select / multi-select types, fetch options if requested.
  const fields: FormattedCustomField[] = [];
  for (const f of visibleFields) {
    const attrs = f.attributes as CustomFieldAttributes;
    let options: FormattedCustomFieldOption[] | null = null;
    if (
      args.include_options &&
      (attrs.data_type_id === 3 || attrs.data_type_id === 5)
    ) {
      options = await fetchOptions(client, f.id);
    }
    fields.push(formatCustomField(f, options));
  }

  const total = response.meta?.total_count;
  const result = formatResponse(fields, args.response_format, () =>
    formatCustomFieldsMarkdown(fields, total),
  );
  return truncateResponse(result, args.response_format);
}

/**
 * Report options in a select / multi-select field that share a name
 * (case-insensitive, trimmed), with how many tasks use each, plus options
 * named like an option ID or the "Unknown (id)" placeholder. Read-only: it
 * never archives or re-points anything, so merges can be decided by hand.
 */
export async function reportDuplicateCustomFieldOptions(
  client: ProductiveClient,
  args: z.infer<typeof ReportDuplicateCustomFieldOptionsSchema>,
): Promise<string> {
  const fieldId = args.custom_field_id;
  const options = await fetchFieldOptions(client, fieldId, { fresh: true });

  const groups = new Map<string, FieldOption[]>();
  for (const option of options) {
    const key = option.name.trim().toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), option]);
  }
  const duplicateGroups = [...groups.values()]
    .filter((group) => group.length > 1)
    .sort((a, b) => b.length - a.length || a[0].name.localeCompare(b[0].name));
  const placeholderLike = options.filter((o) =>
    /^Unknown \(\d+\)$|^\d+$/.test(o.name.trim()),
  );

  // One request per option; the client's rate limiter paces them
  const taskCounts = new Map<string, number>();
  for (const option of [...duplicateGroups.flat(), ...placeholderLike]) {
    if (taskCounts.has(option.id)) continue;
    const response = await client.get<JSONAPIResponse>("/tasks", {
      [`filter[custom_fields][${fieldId}]`]: option.id,
      "page[size]": 1,
    });
    taskCounts.set(option.id, response.meta?.total_count ?? 0);
  }

  // The option the label resolver picks for a name: the lowest live ID
  const resolverPick = (group: FieldOption[]) =>
    group
      .filter((o) => !o.archived)
      .sort((a, b) => Number(a.id) - Number(b.id))[0]?.id;
  const describe = (option: FieldOption, pick?: string) => ({
    id: option.id,
    name: option.name,
    archived: option.archived,
    task_count: taskCounts.get(option.id) ?? 0,
    ...(pick !== undefined ? { used_for_new_tasks: option.id === pick } : {}),
  });

  const report = {
    custom_field_id: fieldId,
    option_count: options.length,
    duplicate_groups: duplicateGroups.map((group) => {
      const pick = resolverPick(group);
      return {
        name: group[0].name.trim(),
        count: group.length,
        options: group.map((o) => describe(o, pick ?? "")),
      };
    }),
    placeholder_like_names: placeholderLike.map((o) => describe(o)),
  };

  const result = formatResponse(report, args.response_format, () => {
    const lines = [
      `# Duplicate options in custom field ${fieldId}`,
      "",
      `${report.option_count} options (live and archived), ${report.duplicate_groups.length} names used more than once. Nothing was changed. Task counts include open and closed tasks. ★ marks the option the label resolver uses for that name (the lowest live ID).`,
    ];
    for (const group of report.duplicate_groups) {
      lines.push("", `## ${group.name} (${group.count})`, "", "| Option ID | Name | Archived | Tasks |", "| --- | --- | --- | --- |");
      for (const o of group.options) {
        lines.push(`| ${o.id}${o.used_for_new_tasks ? " ★" : ""} | ${o.name} | ${o.archived ? "yes" : "no"} | ${o.task_count} |`);
      }
    }
    if (report.placeholder_like_names.length > 0) {
      lines.push("", "## Options named like an ID or placeholder", "", "These were created from option IDs or rendered `Unknown (id)` text passed back as label names.", "", "| Option ID | Name | Archived | Tasks |", "| --- | --- | --- | --- |");
      for (const o of report.placeholder_like_names) {
        lines.push(`| ${o.id} | ${o.name} | ${o.archived ? "yes" : "no"} | ${o.task_count} |`);
      }
    }
    return lines.join("\n");
  });

  return truncateResponse(result, args.response_format);
}
