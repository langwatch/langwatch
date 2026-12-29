import { INDEFINITE_RETENTION_DAYS } from "@langwatch/data-retention-contract";
import { nowEpochMs, Temporal } from "@langwatch/time";

import { isIdIndex } from "../../rules/stored-retention-count.rules.ts";
import {
  StoredRetentionReadOverLimitError,
  type StoredRetentionRepository,
  type StoredRetentionStampRow,
  type StoredRetentionTable,
} from "../stored-retention.repository.ts";

const DAY_MS = 86_400_000;
const SHARED = "";
/** How an id index stamps a row kept forever. */
const ID_INDEX_KEPT_FOREVER_DAYS = 65_535;
/** The days every id index's delete rule waits past a row's own. */
const ID_INDEX_GRACE_DAYS = 7;

/** One stored row as a test puts it: how old it is, and the days it was stamped with. */
export type MemoryStoredRow = Readonly<{
  projectId: string;
  table: string;
  ageDays: number;
  retentionDays: number;
  retentionClass?: StoredRetentionStampRow["retentionClass"];
  /** The organization whose own server holds the row; none for the shared one. */
  organizationId?: string;
}>;

/** Stored rows a test put there, counted as the live store counts them. */
export class MemoryStoredRetentionRepository implements StoredRetentionRepository {
  static create({
    rows = [],
    now = nowEpochMs,
  }: {
    rows?: readonly MemoryStoredRow[];
    now?: () => number;
  } = {}): MemoryStoredRetentionRepository {
    return new MemoryStoredRetentionRepository([...rows], now);
  }

  private constructor(
    readonly rows: MemoryStoredRow[],
    private readonly now: () => number,
  ) {}

  /** Tables whose read fails as an unreachable server would; tests set them. */
  readonly refuseTables = new Set<string>();
  /** Tables whose read never answers, as one still running at a deadline; tests set them. */
  readonly stallTables = new Set<string>();
  /** The most rows a read of a table goes through before it stops at its limit; tests set it. */
  readonly rowLimits = new Map<string, number>();
  /** What each count was asked for, in order. */
  readonly counted: { table: string; projectIds: string[]; partitionId?: string }[] = [];

  async findTables({
    target,
  }: Parameters<StoredRetentionRepository["findTables"]>[0]): Promise<StoredRetentionTable[]> {
    const held = this.rows.filter((row) => serverOf(row) === serverOf(target));
    return [...new Set(held.map((row) => row.table))]
      .toSorted((left, right) => left.localeCompare(right))
      .map((table) => ({
        table,
        time: "OccurredAt",
        hasDeleteRule: true,
        graceDays: isIdIndex(table) ? ID_INDEX_GRACE_DAYS : 0,
      }));
  }

  /** A partition per month of the rows' own days. */
  async findPartitions({
    target,
    table,
  }: Parameters<StoredRetentionRepository["findPartitions"]>[0]): Promise<string[]> {
    const held = this.rows.filter(
      (row) => serverOf(row) === serverOf(target) && row.table === table,
    );
    return [...new Set(held.map((row) => monthOf(this.#storedAt(row))))].toSorted();
  }

  async countStamps({
    target,
    table: { table, graceDays },
    projectIds,
    nowMs,
    storedBeforeMs,
    withDays = false,
    partitionId,
  }: Parameters<StoredRetentionRepository["countStamps"]>[0]): Promise<StoredRetentionStampRow[]> {
    this.counted.push({
      table,
      projectIds: [...projectIds],
      ...(partitionId === undefined ? {} : { partitionId }),
    });
    await this.#answer(table);
    const groups = new Map<string, StoredRetentionStampRow>();
    const read = this.rows
      .filter((row) => serverOf(row) === serverOf(target) && row.table === table)
      .filter((row) => projectIds.includes(row.projectId))
      .map((row) => ({ row, storedAt: this.#storedAt(row) }))
      .filter(({ storedAt }) => storedBeforeMs === undefined || storedAt < storedBeforeMs)
      .filter(({ storedAt }) => partitionId === undefined || monthOf(storedAt) === partitionId);
    if (read.length > (this.rowLimits.get(table) ?? Infinity)) {
      throw new StoredRetentionReadOverLimitError({ table, cause: undefined });
    }
    for (const { row, storedAt } of read) {
      const retentionClass = row.retentionClass ?? null;
      const retentionDays = stampOf(row);
      const key = [row.projectId, retentionClass, retentionDays].join("/");
      const day = Temporal.Instant.fromEpochMilliseconds(storedAt).toString().slice(0, 10);
      const group = groups.get(key);
      const isPast = retentionDays > 0 && storedAt + (retentionDays + graceDays) * DAY_MS < nowMs;
      groups.set(key, {
        projectId: row.projectId,
        retentionClass,
        retentionDays,
        rows: (group?.rows ?? 0) + 1,
        pastDateRows: (group?.pastDateRows ?? 0) + (isPast ? 1 : 0),
        ...(withDays
          ? { storedDays: [...(group?.storedDays ?? []), Math.floor(storedAt / DAY_MS)] }
          : {}),
        oldestDay: group?.oldestDay && group.oldestDay < day ? group.oldestDay : day,
      });
    }
    return [...groups.values()];
  }

  async #answer(table: string): Promise<void> {
    if (this.refuseTables.has(table)) throw new Error(`${table} could not be read`);
    if (this.stallTables.has(table)) await new Promise<never>(() => undefined);
  }

  #storedAt({ ageDays }: MemoryStoredRow): number {
    return this.now() - ageDays * DAY_MS;
  }
}

function monthOf(storedAt: number): string {
  return Temporal.Instant.fromEpochMilliseconds(storedAt).toString().slice(0, 7);
}

/** An id index stamps a row kept forever with its own number. */
function stampOf({ table, retentionDays }: MemoryStoredRow): number {
  const isForever = isIdIndex(table) && retentionDays === ID_INDEX_KEPT_FOREVER_DAYS;
  return isForever ? INDEFINITE_RETENTION_DAYS : retentionDays;
}

function serverOf({ organizationId }: { organizationId?: string }): string {
  return organizationId ?? SHARED;
}
