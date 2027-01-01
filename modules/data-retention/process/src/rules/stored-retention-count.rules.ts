/**
 * Which setting a stored row is compared with, and how many of its days may be gone. Pure.
 * Spec: modules/data-retention/specs/stored-retention-count.feature
 */
import {
  INDEFINITE_RETENTION_DAYS,
  type ResolvedRetention,
  type StoredRetentionClass,
} from "@langwatch/data-retention-contract";
import {
  INDEFINITE_DEFAULT_RETENTION_TABLES,
  RETENTION_TABLE_CATEGORY_MAP,
} from "@langwatch/data-retention-contract/retention-tables";
import { Temporal } from "@langwatch/time";

import type { StoredRetentionStampRow } from "../repositories/stored-retention.repository.ts";

const DAY_MS = 86_400_000;
const categoryByTable: ReadonlyMap<string, StoredRetentionClass> = new Map(
  Object.entries(RETENTION_TABLE_CATEGORY_MAP),
);
const foreverTables: ReadonlySet<string> = new Set(INDEFINITE_DEFAULT_RETENTION_TABLES);
/** Id indexes of these copy no retention: every row is stamped as kept forever. */
const FOREVER_INDEX_SOURCES: ReadonlySet<string> = new Set([
  "gateway_spend",
  "gateway_budget_ledger_events",
]);
/** An id index carries its source's name, and its second key's when it has one. */
const ID_INDEX = /^(\w+?)(?:_by_\w+)?_id_index$/;

export function isIdIndex(table: string): boolean {
  return ID_INDEX.test(table);
}

/**
 * A table no list names is compared with the traces setting, which stamps most tables; an id index
 * with the setting of the table it indexes.
 */
export function retentionClassOfTable(table: string): {
  retentionClass: StoredRetentionClass;
  isListed: boolean;
} {
  const indexed = ID_INDEX.exec(table)?.[1];
  const foreverSources = indexed === undefined ? foreverTables : FOREVER_INDEX_SOURCES;
  const source = indexed ?? table;
  if (foreverSources.has(source)) return { retentionClass: "forever", isListed: true };
  const category = categoryByTable.get(source);
  return { retentionClass: category ?? "traces", isListed: category !== undefined };
}

export function settingDaysOf({
  retentionClass,
  resolved,
}: {
  retentionClass: StoredRetentionClass;
  resolved: ResolvedRetention;
}): number {
  return retentionClass === "forever" ? INDEFINITE_RETENTION_DAYS : resolved[retentionClass];
}

/**
 * The days rows could first be stored on under the setting: the oldest one it still holds, and the
 * project's first. None when it keeps rows forever and the project's creation is unknown.
 */
export function firstPossibleDays({
  settingDays,
  createdAtMs,
  nowMs,
}: {
  settingDays: number;
  createdAtMs: number | undefined;
  nowMs: number;
}): number[] {
  return [
    ...(settingDays === INDEFINITE_RETENTION_DAYS ? [] : [dayNumberOf(nowMs) - settingDays]),
    ...(createdAtMs === undefined ? [] : [dayNumberOf(createdAtMs)]),
  ];
}

/** Days from the latest of `firstDays` to the oldest stored day; quiet days count too. */
export function maxMissingDaysOf({
  oldestDay,
  firstDays,
}: {
  oldestDay: string;
  firstDays: readonly number[];
}): number {
  const oldest = dayNumberOf(Temporal.Instant.from(`${oldestDay}T00:00:00Z`).epochMilliseconds);
  return Math.max(0, oldest - Math.max(...firstDays));
}

/** One table's stamps read in parts, a row per project, kind and stamp as one read answers them. */
export function mergedStampRows(
  rows: readonly StoredRetentionStampRow[],
): StoredRetentionStampRow[] {
  const groups = groupedBy(rows, ({ projectId, retentionClass, retentionDays }) =>
    [projectId, retentionClass ?? "", retentionDays].join("/"),
  );
  return [...groups.values()].flatMap((parts) => {
    const [first] = parts;
    if (!first) return [];
    const oldestDays = parts.flatMap(({ oldestDay }) => oldestDay ?? []).toSorted();
    return {
      ...first,
      rows: parts.reduce((total, part) => total + part.rows, 0),
      pastDateRows: parts.reduce((total, part) => total + part.pastDateRows, 0),
      oldestDay: oldestDays[0] ?? null,
      ...(first.storedDays
        ? { storedDays: [...new Set(parts.flatMap(({ storedDays }) => storedDays ?? []))] }
        : {}),
    };
  });
}

export function groupedBy<Row>(
  rows: readonly Row[],
  keyOf: (row: Row) => string,
): Map<string, Row[]> {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

/** Whole UTC days since 1970, as the stored rows' days are read. */
export function dayNumberOf(instantMs: number): number {
  return Math.floor(instantMs / DAY_MS);
}
