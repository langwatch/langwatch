import { type ClickHouseQueryClient, withoutRemovedTraces } from "@langwatch/clickhouse-client";
import type { CodingAgentTraceSessionRecord } from "@langwatch/coding-agent-contract";
import { EventUtils, SecurityError } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type { CodingAgentTraceSessionRepository as TraceSessionRepository } from "../coding-agent-trace-session.repository.ts";
import { CodingAgentSessionClickHouseRepository } from "./clickhouse.coding-agent-session.repository.ts";
import {
  clickHouseMomentOf,
  parseClickHouseDateTimeMs,
  type ClickHouseMoment,
} from "./clickhouse.mapper.ts";

const TABLE_NAME = "coding_agent_trace_sessions" as const;
/** Every coding-agent table that carries a trace's own rows, its id index and copies included. */
const ERASED_TABLES = [
  TABLE_NAME,
  "coding_agent_trace_sessions_id_index",
  "coding_agent_session_events",
  "coding_agent_session_declarations",
] as const;

/** The columns the by-trace read selects. */
interface TraceSessionReadRow {
  TraceId: string;
  SessionId: string;
  OccurredAt: string;
}

/** The columns the by-session read selects. */
interface RecentTraceSessionReadRow {
  TraceId: string;
  LastOccurredAt: string;
}

const logger = createLogger("langwatch:app-layer:coding-agent:trace-session-repository");

interface ClickHouseWriteRecord {
  [key: string]: unknown;
  TenantId: string;
  TraceId: string;
  SessionId: string;
  OccurredAt: ClickHouseMoment;
  UpdatedAt: ClickHouseMoment;
  _retention_days: number;
}

export class CodingAgentTraceSessionClickHouseRepository implements TraceSessionRepository {
  static create({
    clickhouse,
    defaultTraceRetentionDays,
  }: {
    clickhouse: ClickHouseQueryClient;
    defaultTraceRetentionDays: number;
  }): CodingAgentTraceSessionClickHouseRepository {
    return new CodingAgentTraceSessionClickHouseRepository(clickhouse, defaultTraceRetentionDays);
  }

  private constructor(
    private readonly clickhouse: ClickHouseQueryClient,
    private readonly defaultTraceRetentionDays: number,
  ) {}

  async eraseTraces({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<void> {
    if (traceIds.length === 0) return;
    await this.clickhouse.mutate({
      mutations: ERASED_TABLES.map((table) => ({
        tenantId,
        table,
        change: "DELETE",
        where: "TenantId = {tenantId:String} AND TraceId IN {traceIds:Array(String)}",
        params: { tenantId, traceIds: [...traceIds] },
      })),
    });
  }

  async settleSessionDeletes({
    tenantId,
    sessionIds,
    erasureId,
  }: {
    tenantId: string;
    sessionIds: readonly string[];
    erasureId: string;
  }): Promise<void> {
    await this.clickhouse.settleMutations({
      mutations: sessionIds.flatMap((sessionId) =>
        CodingAgentSessionClickHouseRepository.deletesOf({ tenantId, sessionId, erasureId }),
      ),
    });
  }

  async sessionIdsOfTraces({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<string[]> {
    const sessionIds = new Set<string>();
    for (const table of [TABLE_NAME, "coding_agent_session_events"]) {
      const { rows } = await this.clickhouse.query<{ SessionId: string }>({
        tenantId,
        table,
        kind: "read",
        sql: `SELECT DISTINCT SessionId FROM ${table} WHERE TenantId = {tenantId:String} AND TraceId IN {traceIds:Array(String)}`,
        params: { tenantId, traceIds: [...traceIds] },
      });
      for (const row of rows) sessionIds.add(row.SessionId);
    }
    return [...sessionIds];
  }

  async ensure(records: CodingAgentTraceSessionRecord[], retentionDays?: number): Promise<void> {
    const [first] = records;
    if (!first) return;

    const tenantId = first.tenantId;
    EventUtils.validateTenantId({ tenantId }, "CodingAgentTraceSessionClickHouseRepository.ensure");
    // A batch is written for ONE tenant, so a row from another would land in
    // this tenant's ClickHouse. Refuse rather than cross the line.
    for (const record of records) {
      if (record.tenantId !== tenantId) {
        throw new SecurityError({
          operation: "CodingAgentTraceSessionClickHouseRepository.ensure",
          message: "coding agent trace-session batch spans multiple tenants",
          tenantId,
        });
      }
    }

    const now = clickHouseMomentOf(nowInstant().epochMilliseconds);
    const values: ClickHouseWriteRecord[] = records.map((record) => ({
      TenantId: record.tenantId,
      TraceId: record.traceId,
      SessionId: record.sessionId,
      OccurredAt: clickHouseMomentOf(record.occurredAtMs),
      UpdatedAt: now,
      _retention_days: retentionDays ?? this.defaultTraceRetentionDays,
    }));

    try {
      await this.clickhouse.insert({
        tenantId,
        table: TABLE_NAME,
        rows: values,
        settings: { async_insert: 1, wait_for_async_insert: 1 },
      });
    } catch (error) {
      logger.warn(
        { error, tenantId, count: records.length },
        "failed to write coding agent trace-session mappings",
      );
      throw error;
    }
  }

  /**
   * The mapping row for one trace, null once the trace was removed. IN-tuple dedup, never FINAL.
   * The closing `ORDER BY` is not decoration (ADR-071 sequencing step 4). With the id index
   * on, both the scan and its dedup subquery read only the range the trace's rows span.
   */
  async findByTraceId({
    tenantId,
    traceId,
  }: {
    tenantId: string;
    traceId: string;
  }): Promise<CodingAgentTraceSessionRecord | null> {
    EventUtils.validateTenantId(
      { tenantId },
      "CodingAgentTraceSessionClickHouseRepository.findByTraceId",
    );
    const { rows } = await this.clickhouse.query<TraceSessionReadRow>({
      tenantId,
      table: TABLE_NAME,
      kind: "read",
      sql: `
        SELECT TraceId, SessionId, OccurredAt
        FROM ${TABLE_NAME}
        WHERE TenantId = {tenantId:String}
          AND TraceId = {traceId:String}
          {{idBound:coding_agent_trace_sessions.TraceId:traceId}}
          AND ${withoutRemovedTraces("TenantId = {tenantId:String}")}
          AND (TenantId, TraceId, UpdatedAt) IN (
            SELECT TenantId, TraceId, max(UpdatedAt)
            FROM ${TABLE_NAME}
            WHERE TenantId = {tenantId:String}
              AND TraceId = {traceId:String}
              {{idBound:coding_agent_trace_sessions.TraceId:traceId}}
            GROUP BY TenantId, TraceId
          )
        ORDER BY SessionId != TraceId DESC, OccurredAt DESC, SessionId ASC
        LIMIT 1
      `,
      params: { tenantId, traceId },
      idBound: { fallback: "unbounded" },
    });

    const first = rows[0];
    if (!first) return null;
    return {
      tenantId,
      traceId: first.TraceId,
      sessionId: first.SessionId,
      occurredAtMs: parseClickHouseDateTimeMs(first.OccurredAt),
    };
  }

  /**
   * The session's traces, newest first, counting only each trace's current version. The table is
   * keyed by trace, so the read is a tenant range bounded by the session's window.
   */
  async findRecentBySessionId({
    tenantId,
    sessionId,
    fromMs,
    toMs,
    limit,
  }: {
    tenantId: string;
    sessionId: string;
    fromMs: number;
    toMs: number;
    limit: number;
  }): Promise<CodingAgentTraceSessionRecord[]> {
    EventUtils.validateTenantId(
      { tenantId },
      "CodingAgentTraceSessionClickHouseRepository.findRecentBySessionId",
    );
    const { rows } = await this.clickhouse.query<RecentTraceSessionReadRow>({
      tenantId,
      table: TABLE_NAME,
      kind: "read",
      sql: `
        SELECT TraceId, max(OccurredAt) AS LastOccurredAt
        FROM ${TABLE_NAME}
        WHERE TenantId = {tenantId:String}
          AND SessionId = {sessionId:String}
          AND OccurredAt >= fromUnixTimestamp64Milli({fromMs:Int64})
          AND OccurredAt <= fromUnixTimestamp64Milli({toMs:Int64})
          AND ${withoutRemovedTraces("TenantId = {tenantId:String}")}
          AND (TenantId, TraceId, UpdatedAt) IN (
            SELECT TenantId, TraceId, max(UpdatedAt)
            FROM ${TABLE_NAME}
            WHERE TenantId = {tenantId:String}
              AND TraceId IN (
                SELECT TraceId
                FROM ${TABLE_NAME}
                WHERE TenantId = {tenantId:String}
                  AND SessionId = {sessionId:String}
                  AND OccurredAt >= fromUnixTimestamp64Milli({fromMs:Int64})
                  AND OccurredAt <= fromUnixTimestamp64Milli({toMs:Int64})
              )
            GROUP BY TenantId, TraceId
          )
        GROUP BY TraceId
        ORDER BY LastOccurredAt DESC, TraceId ASC
        LIMIT {limit:UInt32}
      `,
      params: { tenantId, sessionId, fromMs, toMs, limit },
    });

    return rows.map((row) => ({
      tenantId,
      traceId: row.TraceId,
      sessionId,
      occurredAtMs: parseClickHouseDateTimeMs(row.LastOccurredAt),
    }));
  }
}
