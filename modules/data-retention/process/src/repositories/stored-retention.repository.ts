import type { StoredRetentionClass } from "@langwatch/data-retention-contract";

import type { StoredRetentionTime } from "../rules/stored-retention-time.rules.ts";
import type { ClickHouseTarget } from "./retroactive-retention.repository.ts";

/** A table with a retention column, as its server defines it. */
export type StoredRetentionTable = StoredRetentionTime & Readonly<{ table: string }>;

/** One project's rows in one table that share a stamp, and a kind where the table mixes kinds. */
export type StoredRetentionStampRow = Readonly<{
  projectId: string;
  /** Null for a table whose rows all follow the table's own category. */
  retentionClass: StoredRetentionClass | null;
  /** 0 for a row kept forever. */
  retentionDays: number;
  rows: number;
  pastDateRows: number;
  /** The oldest of these rows' days (UTC, YYYY-MM-DD); null when none carries a time. */
  oldestDay: string | null;
  /** The days these rows are of, as whole UTC days since 1970; answered only when asked for. */
  storedDays?: readonly number[];
}>;

/** A read stopped at its time or memory limit; one of fewer rows may answer. */
export class StoredRetentionReadOverLimitError extends Error {
  constructor({ table, cause }: { table: string; cause: unknown }) {
    super(`A stored retention read of ${table} stopped at its limit.`, { cause });
    this.name = "StoredRetentionReadOverLimitError";
  }
}

/** Reads the stamps rows were stored with, on one ClickHouse target. Never what a row holds. */
export interface StoredRetentionRepository {
  /** Every table on the target that carries a retention stamp per project, id indexes too. */
  findTables(input: {
    target: ClickHouseTarget;
    signal?: AbortSignal;
  }): Promise<StoredRetentionTable[]>;
  /** The ids of every partition the table holds rows in. */
  findPartitions(input: {
    target: ClickHouseTarget;
    table: string;
    signal?: AbortSignal;
  }): Promise<string[]>;
  /**
   * The named projects' rows in one table, counted by stamp.
   * @throws {StoredRetentionReadOverLimitError} when the read stops at its time or memory limit
   */
  countStamps(input: {
    target: ClickHouseTarget;
    table: StoredRetentionTable;
    projectIds: readonly string[];
    nowMs: number;
    /** Counts only rows older than this instant. */
    storedBeforeMs?: number;
    /** Names every day a row is of, too. */
    withDays?: boolean;
    /** Counts the rows of this partition only. */
    partitionId?: string;
    /** Stops the read sooner than the longest one statement may take. */
    maxSeconds?: number;
    signal?: AbortSignal;
  }): Promise<StoredRetentionStampRow[]>;
}
