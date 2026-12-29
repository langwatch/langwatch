import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";

import {
  TraceRemovalRepository,
  type TraceUserCount,
} from "../../features/removal/repositories/trace-removal.repository.ts";
import type {
  TraceRemovalRow,
  TraceRemovalRowState,
} from "../../features/removal/rules/trace-removal.rules.ts";

const TABLE = "trace_removals" as const;
const SUMMARIES = "trace_summaries" as const;

type StoredRow = {
  traceId: string;
  state: string;
  occurredAt: string | number;
  removedAt: string | number;
  removedByUserId: string;
  eraseAt: string | number | null;
  requestId: string;
  updatedAt: string | number;
};
type OccurredRow = { traceId: string; occurredAt: string | number };
type CountRow = {
  tenantId: string;
  total: string | number;
  firstAt: string | number;
  lastAt: string | number;
};

/** `trace_removals` and the `trace_summaries` reads removal needs, one tenant at a time. */
export class ClickHouseTraceRemovalRepository extends TraceRemovalRepository {
  readonly #clickhouse: ClickHouseQueryClient;

  private constructor(clickhouse: ClickHouseQueryClient) {
    super();
    this.#clickhouse = clickhouse;
  }

  static create(clickhouse: ClickHouseQueryClient): ClickHouseTraceRemovalRepository {
    return new ClickHouseTraceRemovalRepository(clickhouse);
  }

  async insertRows({
    tenantId,
    rows,
  }: {
    tenantId: string;
    rows: readonly TraceRemovalRow[];
  }): Promise<void> {
    if (rows.length === 0) return;
    await this.#clickhouse.insert({
      tenantId,
      table: TABLE,
      rows: rows.map((row) => ({
        TenantId: row.tenantId,
        TraceId: row.traceId,
        State: row.state,
        OccurredAt: chDateTime(row.occurredAt),
        RemovedAt: chDateTime(row.removedAt),
        RemovedByUserId: row.removedByUserId,
        EraseAt: row.eraseAt === null ? null : chDateTime(row.eraseAt),
        RequestId: row.requestId,
        UpdatedAt: chDateTime(row.updatedAt),
      })),
    });
  }

  async findRows({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<TraceRemovalRow[]> {
    if (traceIds.length === 0) return [];
    const result = await this.#clickhouse.query<StoredRow>({
      tenantId,
      table: TABLE,
      sql: `
        SELECT
          TraceId AS traceId,
          State AS state,
          toUnixTimestamp64Milli(OccurredAt) AS occurredAt,
          toUnixTimestamp64Milli(RemovedAt) AS removedAt,
          RemovedByUserId AS removedByUserId,
          if(isNull(EraseAt), NULL, toUnixTimestamp64Milli(assumeNotNull(EraseAt))) AS eraseAt,
          RequestId AS requestId,
          toUnixTimestamp64Milli(UpdatedAt) AS updatedAt
        FROM ${TABLE}
        WHERE TenantId = {tenantId:String}
          AND TraceId IN {traceIds:Array(String)}
      `,
      params: { tenantId, traceIds: [...traceIds] },
    });
    return result.rows.map((row) => ({
      tenantId,
      traceId: row.traceId,
      state: row.state as TraceRemovalRowState,
      occurredAt: Number(row.occurredAt),
      removedAt: Number(row.removedAt),
      removedByUserId: row.removedByUserId,
      eraseAt: row.eraseAt === null ? null : Number(row.eraseAt),
      requestId: row.requestId,
      updatedAt: Number(row.updatedAt),
    }));
  }

  async hasErasedTraces({ tenantId }: { tenantId: string }): Promise<boolean> {
    const result = await this.#clickhouse.query<{ erased: number }>({
      tenantId,
      table: TABLE,
      sql: `
        SELECT 1 AS erased
        FROM ${TABLE}
        WHERE TenantId = {tenantId:String}
          AND State = 'deleted'
        LIMIT 1
      `,
      params: { tenantId },
    });
    return result.rows.length > 0;
  }

  async findErasedTraceIds({
    tenantId,
    traceIds,
    markedBy,
  }: {
    tenantId: string;
    traceIds: readonly string[];
    markedBy?: number;
  }): Promise<Set<string>> {
    if (traceIds.length === 0) return new Set();
    const result = await this.#clickhouse.query<{ traceId: string }>({
      tenantId,
      table: TABLE,
      sql: `
        SELECT DISTINCT TraceId AS traceId
        FROM ${TABLE}
        WHERE TenantId = {tenantId:String}
          AND TraceId IN {traceIds:Array(String)}
          AND State = 'deleted'
          ${markedBy === undefined ? "" : "AND UpdatedAt <= fromUnixTimestamp64Milli({markedBy:Int64})"}
      `,
      params: {
        tenantId,
        traceIds: [...traceIds],
        ...(markedBy !== undefined && { markedBy }),
      },
    });
    return new Set(result.rows.map((row) => row.traceId));
  }

  async findErasedPage({
    tenantId,
    afterTraceId,
    limit,
  }: {
    tenantId: string;
    afterTraceId: string;
    limit: number;
  }): Promise<{ traceId: string; requestId: string }[]> {
    const result = await this.#clickhouse.query<{ traceId: string; requestId: string }>({
      tenantId,
      table: TABLE,
      sql: `
        SELECT TraceId AS traceId, argMax(RequestId, UpdatedAt) AS requestId
        FROM ${TABLE}
        WHERE TenantId = {tenantId:String}
          AND TraceId > {afterTraceId:String}
          AND State = 'deleted'
        GROUP BY TraceId
        ORDER BY TraceId
        LIMIT {limit:UInt32}
      `,
      params: { tenantId, afterTraceId, limit },
    });
    return result.rows.map(({ traceId, requestId }) => ({ traceId, requestId }));
  }

  async findOccurredAt({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<Map<string, number>> {
    if (traceIds.length === 0) return new Map();
    const result = await this.#clickhouse.query<OccurredRow>({
      tenantId,
      table: SUMMARIES,
      // ID_BOUND_SKIP: the earliest row of any age sets the erase date; ids lead the sort key.
      sql: `
        SELECT TraceId AS traceId, toUnixTimestamp64Milli(min(OccurredAt)) AS occurredAt
        FROM ${SUMMARIES}
        WHERE TenantId = {tenantId:String}
          AND TraceId IN {traceIds:Array(String)}
        GROUP BY TraceId
      `,
      params: { tenantId, traceIds: [...traceIds] },
    });
    return new Map(result.rows.map((row) => [row.traceId, Number(row.occurredAt)]));
  }

  async findFirstSeen({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<Map<string, number>> {
    if (traceIds.length === 0) return new Map();
    const result = await this.#clickhouse.query<OccurredRow>({
      tenantId,
      table: SUMMARIES,
      // ID_BOUND_SKIP: the earliest row of any age sets the floor; ids lead the sort key.
      sql: `
        SELECT TraceId AS traceId,
          toUnixTimestamp64Milli(least(min(OccurredAt), min(CreatedAt))) AS occurredAt
        FROM ${SUMMARIES}
        WHERE TenantId = {tenantId:String}
          AND TraceId IN {traceIds:Array(String)}
        GROUP BY TraceId
      `,
      params: { tenantId, traceIds: [...traceIds] },
    });
    return new Map(result.rows.map((row) => [row.traceId, Number(row.occurredAt)]));
  }

  async countByUserId({
    tenantIds,
    userId,
  }: {
    tenantIds: readonly string[];
    userId: string;
  }): Promise<TraceUserCount[]> {
    const [first] = tenantIds;
    if (first === undefined) return [];
    const result = await this.#clickhouse.query<CountRow>({
      tenantId: first,
      tenantIds,
      table: SUMMARIES,
      sql: `
        SELECT
          TenantId AS tenantId,
          toString(count(DISTINCT TraceId)) AS total,
          toUnixTimestamp64Milli(min(OccurredAt)) AS firstAt,
          toUnixTimestamp64Milli(max(OccurredAt)) AS lastAt
        FROM ${SUMMARIES}
        WHERE TenantId IN ({tenantIds:Array(String)})
          AND Attributes['langwatch.user_id'] = {userId:String}
        GROUP BY TenantId
      `,
      params: { tenantIds: [...tenantIds], userId },
    });
    return result.rows.map((row) => ({
      tenantId: row.tenantId,
      count: Number(row.total),
      firstOccurredAt: Number(row.firstAt),
      lastOccurredAt: Number(row.lastAt),
    }));
  }

  async countTracesBetween({
    tenantId,
    fromOccurredAt,
    toOccurredAt,
  }: {
    tenantId: string;
    fromOccurredAt: number;
    toOccurredAt: number;
  }): Promise<number> {
    const result = await this.#clickhouse.query<{ total: string | number }>({
      tenantId,
      table: SUMMARIES,
      sql: `
        SELECT toString(uniqExact(TraceId)) AS total
        FROM ${SUMMARIES}
        WHERE TenantId = {tenantId:String}
          AND OccurredAt BETWEEN {fromOccurredAt:DateTime64(3)} AND {toOccurredAt:DateTime64(3)}
      `,
      params: {
        tenantId,
        fromOccurredAt: chDateTime(fromOccurredAt),
        toOccurredAt: chDateTime(toOccurredAt),
      },
    });
    return Number(result.rows[0]?.total ?? 0);
  }

  async countMarkedBy({
    tenantId,
    requestIds,
  }: {
    tenantId: string;
    requestIds: readonly string[];
  }): Promise<number> {
    if (requestIds.length === 0) return 0;
    const result = await this.#clickhouse.query<{ total: string | number }>({
      tenantId,
      table: TABLE,
      sql: `
        SELECT toString(uniqExact(TraceId)) AS total
        FROM ${TABLE}
        WHERE TenantId = {tenantId:String}
          AND State = 'deleted'
          AND RequestId IN {requestIds:Array(String)}
      `,
      params: { tenantId, requestIds: [...requestIds] },
    });
    return Number(result.rows[0]?.total ?? 0);
  }

  async findTraceIdsByUserId({
    tenantId,
    userId,
    afterTraceId,
    limit,
    requestId,
  }: {
    tenantId: string;
    userId: string;
    afterTraceId: string;
    limit: number;
    requestId: string;
  }): Promise<string[]> {
    const result = await this.#clickhouse.query<{ traceId: string }>({
      tenantId,
      table: SUMMARIES,
      sql: `
        SELECT DISTINCT TraceId AS traceId
        FROM ${SUMMARIES}
        WHERE TenantId = {tenantId:String}
          AND TraceId > {afterTraceId:String}
          AND Attributes['langwatch.user_id'] = {userId:String}
          AND TraceId NOT IN (
            SELECT TraceId FROM ${TABLE}
            WHERE TenantId = {tenantId:String}
              AND RequestId = {requestId:String}
              AND State = 'deleted'
          )
        ORDER BY TraceId
        LIMIT {limit:UInt32}
      `,
      params: { tenantId, userId, afterTraceId, limit, requestId },
    });
    return result.rows.map((row) => row.traceId);
  }
}

/** DateTime64(3) as the server's basic text form, in UTC. */
function chDateTime(epochMs: number): string {
  return new Date(epochMs).toISOString().replace("T", " ").replace("Z", "");
}
