/**
 * Custom field option names, for every select and multi-select field.
 *
 * Rendering: option IDs are shown by name. On a cache miss the field's options
 * are fetched again (once per miss) before anything is rendered as
 * "Unknown (id)", so options created after the process started (by this
 * server, another process or the Productive UI) still render by name.
 *
 * Labels: names resolve to option IDs case-insensitively after trimming,
 * against a fresh fetch when the cache misses. Creation is serialised per
 * field so concurrent calls for the same new name create one option, and the
 * ID used afterwards is the one the API returns on a re-fetch.
 */

import type { ProductiveClient } from "../client.js";
import type { JSONAPIResponse } from "../types.js";
import { CUSTOM_FIELD_IDS } from "../constants.js";

export interface FieldOption {
  id: string;
  name: string;
  archived: boolean;
}

/** Latest fetch of each field's options, live and archived. */
const fieldOptions = new Map<
  string,
  { options: FieldOption[]; fetchedAt: number }
>();
/** Option ID → name, per field. Archived options stay here: tasks can still carry them. */
const optionNames = new Map<string, Map<string, string>>();
/** Shared in-flight fetch per field, so concurrent misses make one request. */
const inflight = new Map<string, Promise<FieldOption[]>>();
/** IDs still unknown after a refresh, so a deleted option isn't refetched on every call. */
const confirmedMissing = new Map<string, number>();

const OPTIONS_TTL_MS = 5 * 60 * 1000;
const MISSING_RETRY_MS = 5 * 60 * 1000;

async function requestFieldOptions(
  client: ProductiveClient,
  fieldId: string,
): Promise<FieldOption[]> {
  const options: FieldOption[] = [];
  const pageSize = 200;
  for (let page = 1; ; page++) {
    const response = await client.get<JSONAPIResponse>(
      "/custom_field_options",
      {
        "filter[custom_field_id]": fieldId,
        "page[number]": page,
        "page[size]": pageSize,
      },
    );
    const items = Array.isArray(response.data)
      ? response.data
      : [response.data];
    for (const item of items) {
      const attrs = item?.attributes as
        { name?: string; archived_at?: string | null } | undefined;
      if (item?.id && typeof attrs?.name === "string") {
        options.push({
          id: item.id,
          name: attrs.name,
          archived: !!attrs.archived_at,
        });
      }
    }
    const total = response.meta?.total_count ?? 0;
    if (items.length < pageSize || page * pageSize >= total) break;
  }

  fieldOptions.set(fieldId, { options, fetchedAt: Date.now() });
  const names = optionNames.get(fieldId) ?? new Map<string, string>();
  for (const option of options) {
    names.set(option.id, option.name);
    confirmedMissing.delete(`${fieldId}:${option.id}`);
  }
  optionNames.set(fieldId, names);
  return options;
}

/**
 * Fetch a field's options. Concurrent callers share one request unless
 * `fresh` is set, which always starts a new one (used inside the label lock,
 * where an earlier in-flight fetch could predate an option just created).
 */
export function fetchFieldOptions(
  client: ProductiveClient,
  fieldId: string,
  { fresh = false }: { fresh?: boolean } = {},
): Promise<FieldOption[]> {
  if (!fresh) {
    const pending = inflight.get(fieldId);
    if (pending) return pending;
  }
  const request = requestFieldOptions(client, fieldId).finally(() => {
    if (inflight.get(fieldId) === request) inflight.delete(fieldId);
  });
  inflight.set(fieldId, request);
  return request;
}

/** Name of an option, if known. */
export function optionName(
  fieldId: string,
  optionId: string,
): string | undefined {
  return optionNames.get(fieldId)?.get(String(optionId));
}

/** Record a name learned elsewhere (e.g. productive.config.json). */
export function rememberOptionName(
  fieldId: string,
  optionId: string,
  name: string,
): void {
  if (!fieldId || !optionId) return;
  const names = optionNames.get(fieldId) ?? new Map<string, string>();
  if (!names.has(optionId)) names.set(optionId, name);
  optionNames.set(fieldId, names);
}

/**
 * Make sure these option IDs have names, refreshing each field that has an
 * unknown ID once. Never throws: an ID that is still unknown renders as
 * "Unknown (id)".
 */
export async function ensureOptionNames(
  client: ProductiveClient,
  wanted: Map<string, Set<string>>,
): Promise<void> {
  const now = Date.now();
  await Promise.all(
    [...wanted].map(async ([fieldId, ids]) => {
      const missing = [...ids].filter((id) => {
        if (optionName(fieldId, id) !== undefined) return false;
        const checkedAt = confirmedMissing.get(`${fieldId}:${id}`);
        return checkedAt === undefined || now - checkedAt > MISSING_RETRY_MS;
      });
      if (missing.length === 0) return;
      try {
        await fetchFieldOptions(client, fieldId);
      } catch (error) {
        try {
          console.error(
            `Warning: could not refresh options for custom field ${fieldId}: ${error instanceof Error ? error.message : error}`,
          );
        } catch {
          // Ignore logging errors
        }
      }
      for (const id of missing) {
        if (optionName(fieldId, id) === undefined) {
          confirmedMissing.set(`${fieldId}:${id}`, Date.now());
        }
      }
    }),
  );
}

/** Option IDs a value holds (a select holds one, a multi-select an array). */
function optionIdsOf(value: unknown): string[] {
  if (value === null || value === undefined || value === "") return [];
  return (Array.isArray(value) ? value : [value]).map(String);
}

/**
 * Before rendering tasks: resolve the option IDs in Task type, Priority and
 * Labels, refreshing a field's options if any are unknown.
 */
export async function primeTaskOptionNames(
  client: ProductiveClient,
  tasks: Array<
    | { attributes?: { custom_fields?: Record<string, unknown> | null } }
    | null
    | undefined
  >,
): Promise<void> {
  const fields = [
    CUSTOM_FIELD_IDS.TASK_TYPE,
    CUSTOM_FIELD_IDS.PRIORITY,
    CUSTOM_FIELD_IDS.LABELS,
  ].filter(Boolean);
  const wanted = new Map<string, Set<string>>();
  for (const task of tasks) {
    const custom = task?.attributes?.custom_fields ?? {};
    for (const fieldId of fields) {
      for (const id of optionIdsOf(custom[fieldId])) {
        if (!wanted.has(fieldId)) wanted.set(fieldId, new Set());
        wanted.get(fieldId)!.add(id);
      }
    }
  }
  if (wanted.size > 0) await ensureOptionNames(client, wanted);
}

// ---------------------------------------------------------------------------
// Label names → option IDs
// ---------------------------------------------------------------------------

const locks = new Map<string, Promise<void>>();

/** Run `fn` with exclusive access to a field's option creation. */
export async function withFieldLock<T>(
  fieldId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const previous = locks.get(fieldId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => (release = resolve));
  const tail = previous.then(() => current);
  locks.set(fieldId, tail);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (locks.get(fieldId) === tail) locks.delete(fieldId);
  }
}

const PLACEHOLDER_NAME = /^Unknown \(\d+\)$/;
const NUMERIC_NAME = /^\d+$/;

/**
 * Trim a requested label name and refuse values that are really option IDs
 * or the "Unknown (id)" placeholder, which would otherwise be created as new
 * options named after them.
 */
export function normaliseLabelName(raw: string): string {
  const name = raw.trim();
  if (!name) throw new Error("Label names cannot be empty.");
  if (PLACEHOLDER_NAME.test(name) || NUMERIC_NAME.test(name)) {
    throw new Error(
      `"${name}" is not a label name: it looks like an option ID or the "Unknown (id)" placeholder. Pass label names such as "Roadmap-Package". To keep a task's existing labels, leave labels out.`,
    );
  }
  return name;
}

/**
 * The live option for a name (case-insensitive, trimmed). Where duplicates
 * exist, the lowest ID wins, so every process picks the same one.
 */
function liveOptionIdByName(fieldId: string, name: string): string | undefined {
  const key = name.trim().toLowerCase();
  return (fieldOptions.get(fieldId)?.options ?? [])
    .filter((o) => !o.archived && o.name.trim().toLowerCase() === key)
    .sort((a, b) => Number(a.id) - Number(b.id))[0]?.id;
}

async function createOption(
  client: ProductiveClient,
  fieldId: string,
  name: string,
): Promise<void> {
  await client.post<JSONAPIResponse>("/custom_field_options", {
    data: {
      type: "custom_field_options",
      attributes: { name },
      relationships: {
        custom_field: { data: { type: "custom_fields", id: fieldId } },
      },
    },
  });
  try {
    console.error(`Created new label option: "${name}"`);
  } catch {
    // Ignore logging errors
  }
}

/**
 * Resolve label names to option IDs in the Labels field, creating any that
 * don't exist. Throws (and creates nothing) if a name is invalid or the
 * field's options can't be fetched.
 */
export async function resolveLabelOptionIds(
  client: ProductiveClient,
  labels: string[],
): Promise<string[]> {
  const fieldId = CUSTOM_FIELD_IDS.LABELS;
  if (!fieldId) return [];
  const names = labels.map(normaliseLabelName);

  const cached = fieldOptions.get(fieldId);
  if (!cached || Date.now() - cached.fetchedAt > OPTIONS_TTL_MS) {
    await fetchFieldOptions(client, fieldId);
  }

  const ids: string[] = [];
  for (const name of names) {
    const id =
      liveOptionIdByName(fieldId, name) ??
      (await withFieldLock(fieldId, async () => {
        // Another call (or process) may have created it since our last fetch
        await fetchFieldOptions(client, fieldId, { fresh: true });
        const existing = liveOptionIdByName(fieldId, name);
        if (existing) return existing;

        await createOption(client, fieldId, name);
        await fetchFieldOptions(client, fieldId, { fresh: true });
        const created = liveOptionIdByName(fieldId, name);
        if (!created) {
          throw new Error(
            `Created label "${name}" but it was not in the Labels field's options afterwards.`,
          );
        }
        return created;
      }));
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** Test hook: forget all cached options and locks. */
export function resetOptionCaches(): void {
  fieldOptions.clear();
  optionNames.clear();
  inflight.clear();
  confirmedMissing.clear();
  locks.clear();
}
