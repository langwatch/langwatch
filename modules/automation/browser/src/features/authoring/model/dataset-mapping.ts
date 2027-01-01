/** The column mapping of an "Add to dataset" action: what fills each column before a change. */
import type { AutomationFollowUpPrivacy } from "@langwatch/automation-contract";
import {
  type DatasetColumns,
  datasetColumnsSchema,
  MATCHED_RESULT_SOURCE,
} from "@langwatch/dataset-contract";

import type { DatasetMapping, TraceMappingEntry } from "./dataset-slice.ts";

/**
 * Obvious trace source for a dataset column by its lower-cased name,
 * mirroring the dataset-view mapping editor so authored triggers get the
 * same defaults; unlisted columns fall back to `metadata` (`entryForColumn`).
 */
const INFERRED_SOURCE_BY_COLUMN_NAME: Record<string, string> = {
  trace_id: "trace_id",
  timestamp: "timestamp",
  input: "input",
  question: "input",
  user_input: "input",
  output: "output",
  answer: "output",
  response: "output",
  result: "output",
  expected_output: "output",
  total_cost: "metrics.total_cost",
  contexts: "contexts.string_list",
  spans: "spans",
};

function inferredEntryOf(name: string): TraceMappingEntry | undefined {
  const source = INFERRED_SOURCE_BY_COLUMN_NAME[name.toLowerCase()];
  return source ? { source, key: "", subkey: "" } : undefined;
}

/** Derive one column's mapping entry. Known names map to their obvious trace
 *  source; anything else maps to the trace metadata field of the same name,
 *  a sensible, non-empty default rather than an unmapped (blank) column. */
function entryForColumn(name: string): TraceMappingEntry {
  return inferredEntryOf(name) ?? { source: "metadata", key: name, subkey: "" };
}

/** Build a complete `{ source, key, subkey }` mapping from a dataset's
 *  columns. Guarantees a non-empty mapping whenever the dataset has columns,
 *  so records persisted by an authored trigger carry those columns. */
export function deriveMappingFromColumns(columns: DatasetColumns): DatasetMapping {
  return {
    mapping: Object.fromEntries(
      columns.map((column) => [column.name, entryForColumn(column.name)]),
    ),
    expansions: [],
  };
}

/** Read a dataset's `columnTypes` JSON column into the typed column list,
 *  tolerating malformed/legacy values (returns []). */
export function columnsOf(dataset: { columnTypes?: unknown } | undefined): DatasetColumns {
  if (!dataset) return [];
  const parsed = datasetColumnsSchema.safeParse(dataset.columnTypes);
  return parsed.success ? parsed.data : [];
}

/** Columns whose mapping is still the fallback: the trace metadata key with
 *  the column's own name. Worth naming, since a trace without that key leaves
 *  the column empty. */
export function metadataFallbackColumns(mapping: DatasetMapping): string[] {
  return Object.entries(mapping.mapping)
    .filter(([column, entry]) => entry.source === "metadata" && entry.key === column)
    .map(([column]) => column);
}

export function hasMapping(mapping: DatasetMapping): boolean {
  return Object.keys(mapping.mapping).length > 0;
}

/** A value of the matched evaluation result a column can take, named as the picker shows it. */
export type MatchedResultField = Readonly<{ key: string; label: string }>;

/** The result's own values, by the column the follow-up's statement selects. */
const RESULT_FIELDS: readonly MatchedResultField[] = ["Passed", "Score", "Label", "Reason"].map(
  (key) => ({ key, label: key }),
);

/** What a follow-up's columns can read off its evaluation: the result, then its variables. */
export function matchedResultFieldsOf(variables: readonly string[]): readonly MatchedResultField[] {
  const own = new Set(RESULT_FIELDS.map(({ key }) => key));
  return [
    ...RESULT_FIELDS,
    ...variables.filter((name) => !own.has(name)).map((name) => ({ key: name, label: name })),
  ];
}

/** Trace fields no privacy rule touches: ids, times, metrics and what members annotated. */
const UNRESTRICTED_SOURCE = /^$|^timestamp$|_id$|^metrics\.|^annotations/;

type ColumnRestriction = "stays_empty" | "loses_parts" | "none";

function restrictionOf({
  entry: { source, key },
  privacy,
}: {
  entry: TraceMappingEntry;
  privacy: AutomationFollowUpPrivacy;
}): ColumnRestriction {
  const emptyWhen = (isHidden: boolean) => (isHidden ? "stays_empty" : "none");
  if (source === MATCHED_RESULT_SOURCE) {
    if (key === "Reason") return emptyWhen(privacy.hidesOutput);
    const isOwn = RESULT_FIELDS.some((field) => field.key === key);
    return emptyWhen(!isOwn && privacy.hidesVariables);
  }
  if (source === "input") return emptyWhen(privacy.hidesInput);
  if (source === "output") return emptyWhen(privacy.hidesOutput);
  return privacy.hidesVariables && !UNRESTRICTED_SOURCE.test(source) ? "loses_parts" : "none";
}

/** The columns a privacy rule empties, and those it can only take a part out of. */
export function restrictedColumnsOf({
  mapping,
  privacy,
}: {
  mapping: DatasetMapping;
  privacy: AutomationFollowUpPrivacy;
}): Record<Exclude<ColumnRestriction, "none">, string[]> {
  const columns = Object.entries(mapping.mapping);
  const columnsWith = (restriction: ColumnRestriction) =>
    columns
      .filter(([, entry]) => restrictionOf({ entry, privacy }) === restriction)
      .map(([column]) => column);
  return { stays_empty: columnsWith("stays_empty"), loses_parts: columnsWith("loses_parts") };
}

/** "TraceId", "trace_id" and "trace id" read as one name, as the dataset writer matches them. */
function looseNameOf(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

const UNMAPPED: TraceMappingEntry = { source: "", key: "", subkey: "" };

/**
 * What fills a follow-up's columns until the member changes it: the trace id, the result's value or
 * the variable of the same name. `readsTrace` adds the trace fields a picked dataset starts from;
 * without it the mapping says what an action saved with no mapping fills.
 */
export function startingResultMapping({
  columns,
  fields,
  readsTrace,
}: {
  columns: readonly string[];
  fields: readonly MatchedResultField[];
  readsTrace: boolean;
}): DatasetMapping {
  const keyByName = new Map(fields.map(({ key }) => [looseNameOf(key), key]));
  const entryOf = (column: string): TraceMappingEntry => {
    const name = looseNameOf(column);
    if (name === "traceid") return { source: "trace_id", key: "", subkey: "" };
    const key = keyByName.get(name);
    if (key !== undefined) return { source: MATCHED_RESULT_SOURCE, key, subkey: "" };
    return (readsTrace ? inferredEntryOf(column) : undefined) ?? UNMAPPED;
  };
  return {
    mapping: Object.fromEntries(columns.map((column) => [column, entryOf(column)])),
    expansions: [],
  };
}
