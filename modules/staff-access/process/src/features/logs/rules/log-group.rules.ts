import {
  STAFF_ACCESS_LOG_LEVELS,
  STAFF_ACCESS_LOG_SERVICES,
  STAFF_ACCESS_LOG_UNSET,
  type STAFF_ACCESS_LOG_FUNCTIONS,
  type StaffAccessFunctionOutput,
  type StaffAccessLogField,
} from "@langwatch/staff-access-contract";

import type { LogGroup } from "../../../channels/log-reader.channel.ts";
import { isoOfMs } from "../../../rules/staff-access-function.rules.ts";

type LogAnswer = StaffAccessFunctionOutput<keyof typeof STAFF_ACCESS_LOG_FUNCTIONS>;
export type LogGroupRow = LogAnswer["groups"]["items"][number];

/** An id, a name from our own code or a code; a sentence, a URL or an email is none of them. */
const IDENTIFIER = /^(?!.*:\/\/)[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/;
/** A queue logs its name in the braces Redis reads as a hash tag. */
const HASH_TAG = /^\{(.*)\}$/;
/** The fields whose every value is known. */
const CLOSED_VALUES: Partial<Record<StaffAccessLogField, readonly string[]>> = {
  service: STAFF_ACCESS_LOG_SERVICES,
  level: STAFF_ACCESS_LOG_LEVELS,
};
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
    const by = Object.fromEntries(
      fields.map((name) => [name, plainValueOf({ field: name, value: group.by[name] })]),
    );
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

/** The ids the groups name as a tenant, to look up; a value that is no id is left out. */
export function tenantIdsNamedBy(groups: readonly LogGroup[]): string[] {
  const values = groups.map(({ by }) => plainValueOf({ field: "tenant", value: by.tenant }));
  return [...new Set(values)].filter((id) => id !== STAFF_ACCESS_LOG_UNSET && id !== OTHER);
}

/** The groups with a tenant the platform holds kept as it is, any other id "unknown". */
export function withKnownTenants({
  groups,
  knownIds,
}: {
  groups: readonly LogGroup[];
  knownIds: ReadonlySet<string>;
}): LogGroup[] {
  const kept = new Set([...knownIds, STAFF_ACCESS_LOG_UNSET, OTHER]);
  return groups.map((group) => {
    if (group.by.tenant === undefined) return group;
    const tenant = plainValueOf({ field: "tenant", value: group.by.tenant });
    return { ...group, by: { ...group.by, tenant: kept.has(tenant) ? tenant : UNKNOWN } };
  });
}

function plainValueOf({
  field,
  value,
}: {
  field: StaffAccessLogField;
  value: string | undefined;
}): string {
  if (value === undefined || value === STAFF_ACCESS_LOG_UNSET) return STAFF_ACCESS_LOG_UNSET;
  const closed = CLOSED_VALUES[field];
  if (closed) return closed.includes(value) ? value : OTHER;
  const name = field === "queue" ? value.replace(HASH_TAG, "$1") : value;
  return IDENTIFIER.test(name) ? name : OTHER;
}
