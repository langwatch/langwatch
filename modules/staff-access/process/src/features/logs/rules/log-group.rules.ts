import {
  STAFF_ACCESS_LOG_UNSET,
  type STAFF_ACCESS_LOG_FUNCTIONS,
  type StaffAccessFunctionOutput,
  type StaffAccessLogField,
} from "@langwatch/staff-access-contract";

import type { LogGroup } from "../../../channels/log-reader.channel.ts";
import { isoOfMs } from "../../../rules/staff-access-function.rules.ts";

type LogAnswer = StaffAccessFunctionOutput<keyof typeof STAFF_ACCESS_LOG_FUNCTIONS>;
export type LogGroupRow = LogAnswer["groups"]["items"][number];

/** An id, a name from our own code or a code; a sentence or an address is none of them. */
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/;
const OTHER = "other";
const UNKNOWN = "unknown";
/** Digits enough for any count, so counts compare as text. */
const COUNT_DIGITS = 16;

/** Groups by `fields` alone, their buckets summed; the reader's other fields are dropped. */
export function logRowsOf({
  groups,
  fields,
}: {
  groups: readonly LogGroup[];
  fields: readonly StaffAccessLogField[];
}): LogGroupRow[] {
  const merged = new Map<
    string,
    { by: Partial<Record<StaffAccessLogField, string>>; buckets: Map<number, number> }
  >();
  for (const group of groups) {
    const by = Object.fromEntries(fields.map((name) => [name, plainValueOf(group.by[name])]));
    const key = JSON.stringify(fields.map((name) => by[name]));
    const row = merged.get(key) ?? { by, buckets: new Map<number, number>() };
    for (const [start, count] of group.points) {
      row.buckets.set(start, (row.buckets.get(start) ?? 0) + count);
    }
    merged.set(key, row);
  }
  return [...merged.values()].filter(({ buckets }) => buckets.size > 0).map(rowOf);
}

function rowOf({
  by,
  buckets,
}: {
  by: LogGroupRow["by"];
  buckets: ReadonlyMap<number, number>;
}): LogGroupRow {
  const points = [...buckets].toSorted(([a], [b]) => a - b);
  const times = points.map(([start]) => isoOfMs(start * 1000));
  const counts = points.map(([, count]) => count);
  return {
    by,
    records: counts.reduce((sum, count) => sum + count, 0),
    firstBucketAt: times[0] ?? "",
    lastBucketAt: times.at(-1) ?? "",
    times,
    counts,
  };
}

/** Sorts most records first; equal counts by their values. */
export function logRowKeyOf(row: LogGroupRow): string {
  const rank = String(Number.MAX_SAFE_INTEGER - row.records).padStart(COUNT_DIGITS, "0");
  return `${rank}/${JSON.stringify(row.by)}`;
}

/** The row with a tenant the platform holds kept as it is, any other "unknown". */
export function withKnownTenant({
  row,
  knownIds,
}: {
  row: LogGroupRow;
  knownIds: ReadonlySet<string>;
}): LogGroupRow {
  const { tenant } = row.by;
  if (tenant === undefined || tenant === STAFF_ACCESS_LOG_UNSET || tenant === OTHER) return row;
  return knownIds.has(tenant) ? row : { ...row, by: { ...row.by, tenant: UNKNOWN } };
}

function plainValueOf(value: string | undefined): string {
  if (value === undefined) return STAFF_ACCESS_LOG_UNSET;
  return IDENTIFIER.test(value) ? value : OTHER;
}
