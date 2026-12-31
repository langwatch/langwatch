/**
 * Which attributes a trace filter reads, so a filter answers nothing by an attribute a data-privacy
 * rule restricts from the reader. Shared by the trace search and every chart narrowed by it.
 */

import { customMetadataKeyNames } from "../query/trace-custom-metadata-conditions.ts";

/** One attribute a filter reads: the field that names it, and the value it is compared with. */
export type FilterAttributeRead = Readonly<{ field: string; attribute: string; value?: string }>;

export const EVENT_TYPE_ATTRIBUTE = "event.type";

/** The attribute each filter field of one attribute's values reads. */
const FIELD_ATTRIBUTES: ReadonlyMap<string, readonly string[]> = new Map([
  ["metadata.user_id", ["langwatch.user_id"]],
  ["metadata.thread_id", ["gen_ai.conversation.id"]],
  ["metadata.customer_id", ["langwatch.customer_id"]],
  ["metadata.labels", ["langwatch.labels", "metadata.labels"]],
  ["metadata.prompt_ids", ["langwatch.prompt_ids"]],
  ["traces.origin", ["langwatch.origin"]],
  ["spans.type", ["langwatch.span.type"]],
  ["spans.model", ["metadata.model"]],
  ["events.event_type", [EVENT_TYPE_ATTRIBUTE]],
]);

/** The fields that select names of an event's record, and what each strips off the name. */
const EVENT_NAME_FIELD_RECORDS: ReadonlyMap<string, string> = new Map([
  ["events.metrics.key", "event.metrics."],
  ["events.event_details.key", "event.details."],
]);

/** A filter sends a key's dots as middle dots. */
const attributeKeyOf = (key: string): string => key.replaceAll("·", ".");

/** An event key as the picker names it and as the filter's query reads it, the dots unchanged. */
const eventKeyNames = ({ record, key }: { record: string; key: string }): string[] => [
  ...new Set([`${record}${attributeKeyOf(key)}`, `${record}${key}`, attributeKeyOf(key), key]),
];

/** Whether the field selects attribute names rather than one attribute's values. */
export const isAttributeNameFilter = (field: string): boolean =>
  field === "metadata.key" || EVENT_NAME_FIELD_RECORDS.has(field);

/** The attributes a filter field reads; `names` are those a filter of names selects. */
export function filterFieldAttributes({
  field,
  key,
  subkey,
  names = [],
}: {
  field: string;
  key?: string | undefined;
  subkey?: string | undefined;
  names?: readonly string[];
}): readonly string[] {
  if (field === "metadata.key") return names.flatMap(customMetadataKeyNames);
  if (field === "metadata.value") return key ? customMetadataKeyNames(key) : [];
  // The key of an event filter is the type of the events it is narrowed to.
  const eventType = key ? [EVENT_TYPE_ATTRIBUTE] : [];
  const record = EVENT_NAME_FIELD_RECORDS.get(field);
  if (record !== undefined) {
    return [...names.flatMap((key) => eventKeyNames({ record, key })), ...eventType];
  }
  if (field === "events.metrics.value") {
    return [...eventKeyNames({ record: "event.metrics.", key: subkey ?? "" }), ...eventType];
  }
  return FIELD_ATTRIBUTES.get(field) ?? [];
}

/** The values selected under each key and subkey of a filter; an empty selection has none. */
function selectionsOf(
  filter: unknown,
  keys: readonly string[] = [],
): { keys: readonly string[]; values: string[] }[] {
  if (Array.isArray(filter)) {
    return filter.length > 0 ? [{ keys, values: filter.map(String) }] : [];
  }
  if (filter === null || typeof filter !== "object") return [];
  return Object.entries(filter).flatMap(([key, nested]) => selectionsOf(nested, [...keys, key]));
}

/** Every attribute the filters read, as they were sent: nothing here depends on their schema. */
export function filterAttributeReads(filters: unknown): FilterAttributeRead[] {
  if (filters === null || typeof filters !== "object") return [];
  return Object.entries(filters).flatMap(([field, filter]) =>
    selectionsOf(filter).flatMap(({ keys: [key, subkey], values }) =>
      filterFieldAttributes({ field, key, subkey, names: values }).flatMap((attribute) =>
        field === "metadata.value"
          ? values.map((value) => ({ field, attribute, value }))
          : [{ field, attribute }],
      ),
    ),
  );
}
