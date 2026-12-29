import {
  type ClickHouseQueryClient,
  COUNT_SETTINGS,
  ID_INDEX_KEPT_FOREVER_DAYS,
} from "@langwatch/clickhouse-client";
import { retentionCategories } from "@langwatch/data-retention-contract";
import { EventLogRetention } from "@langwatch/eventing/server";
import { z } from "zod";

import { EVENT_LOG_RETENTION_CLASSIFICATION } from "../../rules/event-log-retention.rules.ts";
import { isIdIndex } from "../../rules/stored-retention-count.rules.ts";
import { storedRetentionTimeOf } from "../../rules/stored-retention-time.rules.ts";
import {
  StoredRetentionReadOverLimitError,
  type StoredRetentionRepository,
  type StoredRetentionStampRow,
  type StoredRetentionTable,
} from "../stored-retention.repository.ts";

const DAY_SECONDS = 86_400;
/** A few threads: the count runs beside customer queries. */
const MAX_THREADS = 4;
/** A statement stopped at its time (159, 160 when estimated) or memory (241) limit. */
const OVER_LIMIT_CODES: ReadonlySet<string> = new Set(["159", "160", "241"]);
const OVER_LIMIT_MESSAGE = /TIMEOUT_EXCEEDED|TOO_SLOW|MEMORY_LIMIT_EXCEEDED/;

const tableRowsSchema = z.array(
  z.object({
    table: z.string(),
    engineFull: z.string(),
    partitionKey: z.string(),
  }),
);
const partitionRowsSchema = z.array(z.object({ partitionId: z.string() }));
/** ClickHouse's JSON output sends a UInt64 as a string. */
const stampRowsSchema = z.array(
  z.object({
    projectId: z.string(),
    retentionClass: z.enum([...retentionCategories, "forever", ""]),
    retentionDays: z.coerce.number(),
    rows: z.coerce.number(),
    pastDateRows: z.coerce.number(),
    oldestDay: z.string(),
    storedDays: z.array(z.coerce.number()).optional(),
  }),
);
/** What an aggregate over no dated row answers. */
const NO_DAY = "1970-01-01";

export class ClickHouseStoredRetentionRepository implements StoredRetentionRepository {
  static create({
    clickhouse,
  }: {
    clickhouse: ClickHouseQueryClient;
  }): ClickHouseStoredRetentionRepository {
    return new ClickHouseStoredRetentionRepository(
      clickhouse,
      EventLogRetention.create({
        client: clickhouse,
        classification: EVENT_LOG_RETENTION_CLASSIFICATION,
      }),
    );
  }

  private constructor(
    private readonly clickhouse: ClickHouseQueryClient,
    private readonly eventLogRetention: EventLogRetention,
  ) {}

  async findTables({
    target,
    signal,
  }: Parameters<StoredRetentionRepository["findTables"]>[0]): Promise<StoredRetentionTable[]> {
    const { rows } = await this.clickhouse.query<unknown>({
      signal,
      tenantId: "",
      ...target,
      table: "system.tables",
      kind: "read",
      sql: `
        SELECT name AS table, engine_full AS engineFull, partition_key AS partitionKey
        FROM system.tables
        WHERE database = currentDatabase()
          AND engine LIKE '%MergeTree'
          AND NOT startsWith(name, '.inner')
          AND name IN (
            SELECT table FROM system.columns
            WHERE database = currentDatabase() AND name IN ('_retention_days', 'TenantId')
            GROUP BY table HAVING count() = 2
          )
        ORDER BY name
      `,
      // System.tables carries no tenant column: this asks what the routed server holds.
      SKIP_TENANT_CHECK: true,
    });
    return tableRowsSchema
      .parse(rows)
      .map(({ table, ...definition }) => ({ table, ...storedRetentionTimeOf(definition) }));
  }

  async findPartitions({
    target,
    table,
    signal,
  }: Parameters<StoredRetentionRepository["findPartitions"]>[0]): Promise<string[]> {
    const { rows } = await this.clickhouse.query<unknown>({
      signal,
      tenantId: "",
      ...target,
      table: "system.parts",
      kind: "read",
      sql: `
        SELECT DISTINCT partition_id AS partitionId
        FROM system.parts
        WHERE database = currentDatabase() AND table = {table:String} AND active
        ORDER BY partitionId
      `,
      params: { table },
      // System.parts carries no tenant column: this asks what the routed server holds.
      SKIP_TENANT_CHECK: true,
    });
    return partitionRowsSchema.parse(rows).map(({ partitionId }) => partitionId);
  }

  async countStamps({
    target,
    table: { table, time, graceDays },
    projectIds,
    nowMs,
    storedBeforeMs,
    withDays = false,
    partitionId,
    maxSeconds = COUNT_SETTINGS.max_execution_time,
    signal,
  }: Parameters<StoredRetentionRepository["countStamps"]>[0]): Promise<StoredRetentionStampRow[]> {
    if (projectIds.length === 0) return [];
    const seconds = time === null ? "0" : `toUnixTimestamp(${time})`;
    const narrowed = narrowing({ seconds, storedBeforeMs, partitionId });
    const isDated = `${seconds} > 0`;
    const days = isIdIndex(table)
      ? `if(_retention_days = ${ID_INDEX_KEPT_FOREVER_DAYS}, 0, _retention_days)`
      : "_retention_days";
    const read = this.clickhouse.query<unknown>({
      signal,
      tenantId: "",
      ...target,
      table,
      kind: "read",
      sql: `
        SELECT
          TenantId AS projectId,
          ${this.#classSql(table)} AS retentionClass,
          ${days} AS retentionDays,
          count() AS rows,
          countIf(
            ${days} > 0 AND ${isDated}
            AND ${seconds} + (${days} + ${graceDays}) * ${DAY_SECONDS} < {nowSeconds:UInt32}
          ) AS pastDateRows,
          toString(toDate(minIf(${seconds}, ${isDated}), 'UTC')) AS oldestDay
          ${withDays ? `, groupUniqArrayIf(intDiv(${seconds}, ${DAY_SECONDS}), ${isDated}) AS storedDays` : ""}
        FROM ${quotedName(table)}
        WHERE TenantId IN {projectIds:Array(String)}
          ${narrowed.sql}
        GROUP BY projectId, retentionClass, retentionDays
        ORDER BY projectId, retentionClass, retentionDays
      `,
      params: {
        projectIds: [...projectIds],
        nowSeconds: Math.floor(nowMs / 1000),
        ...narrowed.params,
      },
      settings: {
        max_execution_time: Math.min(COUNT_SETTINGS.max_execution_time, maxSeconds),
        max_threads: MAX_THREADS,
      },
      retryOnTimeout: false,
      // The named projects span organizations on one server; the statement filters on their ids.
      SKIP_TENANT_CHECK: true,
      // Rows about to expire sit in the oldest partitions, so every partition is read.
      SKIP_COLD_SCAN_CHECK: true,
    });
    const { rows } = await read.catch((error: unknown) => {
      throw isOverLimit(error)
        ? new StoredRetentionReadOverLimitError({ table, cause: error })
        : error;
    });
    return stampRowsSchema.parse(rows).map(({ storedDays, ...row }) => ({
      ...row,
      ...(storedDays ? { storedDays } : {}),
      retentionClass: row.retentionClass === "" ? null : row.retentionClass,
      oldestDay: row.oldestDay === NO_DAY ? null : row.oldestDay,
    }));
  }

  /** The event log mixes kinds of row in one table, so eventing names each row's own. */
  #classSql(table: string): string {
    if (!this.eventLogRetention.tables.includes(table)) return "''";
    const classSql =
      table === this.eventLogRetention.idIndexTable
        ? this.eventLogRetention.idIndexRetentionClassSql()
        : this.eventLogRetention.retentionClassSql();
    return `replaceOne(${classSql}, '${EVENT_LOG_RETENTION_CLASSIFICATION.indefiniteClass}', 'forever')`;
  }
}

/** What a count leaves out of its projects' rows, as conditions and their parameters. */
function narrowing({
  seconds,
  storedBeforeMs,
  partitionId,
}: Pick<
  Parameters<StoredRetentionRepository["countStamps"]>[0],
  "storedBeforeMs" | "partitionId"
> & { seconds: string }): { sql: string; params: Record<string, string | number> } {
  const isOlder = `AND ${seconds} < {storedBeforeSeconds:UInt32}`;
  const isInPartition = "AND _partition_id = {partitionId:String}";
  return {
    sql: [
      ...(storedBeforeMs === undefined ? [] : [isOlder]),
      ...(partitionId === undefined ? [] : [isInPartition]),
    ].join(" "),
    params: {
      ...(storedBeforeMs === undefined
        ? {}
        : { storedBeforeSeconds: Math.floor(storedBeforeMs / 1000) }),
      ...(partitionId === undefined ? {} : { partitionId }),
    },
  };
}

function isOverLimit(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = "code" in error ? String(error.code) : "";
  return OVER_LIMIT_CODES.has(code) || OVER_LIMIT_MESSAGE.test(error.message);
}

/** A name the server gave, as a statement can carry it: a plain one as it is. */
function quotedName(table: string): string {
  if (/^\w+$/.test(table)) return table;
  return `\`${table.replaceAll(/[\\`]/g, (character) => `\\${character}`)}\``;
}
