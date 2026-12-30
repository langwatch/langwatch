/**
 * Set membership over trace_summaries without dedup via TenantId-first predicate.
 */
import {
  ClickHouseColumns,
  type ClickHouseQueryClient,
  COUNT_SETTINGS,
  removedTraceKeys,
  withoutRemovedTraces,
} from "@langwatch/clickhouse-client";
import { createLogger, type Logger } from "@langwatch/observability";
import type {
  LateArrival,
  LateArrivalsInput,
  LateTraceCountInput,
  TraceCost,
  TraceHeadline,
  TracePresence,
  TraceStartTime,
  TraceUsageCount,
} from "@langwatch/trace-contract";
import {
  EVALUATION_QUEUE_ALLOWANCE_MS,
  isStorageAnchoredVersion,
  LATE_TRACE_LIMIT_MS,
} from "@langwatch/trace-contract";
import { z } from "zod";

import { TraceExistenceRepository, type TraceProjectCount } from "../trace-existence.repository.ts";
import type { TraceClickHouseResolver } from "./clickhouse.trace-member-client.repository.ts";
import { chNumber, chString } from "./stored-span-row.mapper.ts";

const traceIdRowsSchema = z.array(z.looseObject({ TraceId: chString }));
const tenantIdRowsSchema = z.array(z.looseObject({ TenantId: chString }));
const totalRowsSchema = z.array(z.looseObject({ Total: chString }));
const projectCountRowsSchema = z.array(
  z.looseObject({ TenantId: chString, Total: chNumber, LastAtMs: chNumber }),
);
/** Project ids per set statement, as data-retention's `RETENTION_LOOKUP_CHUNK`. */
const PROJECT_COUNT_CHUNK = 1_000;
const presenceRowsSchema = z.array(
  z.looseObject({ FirstSeenMs: chNumber, LastSeenMs: chNumber, SpanCount: chNumber }),
);
const traceStartRowsSchema = z.array(
  z.looseObject({
    TraceId: chString,
    Version: chString,
    EarliestSpanStartMs: chNumber,
    OccurredAtMs: chNumber,
  }),
);
const lateTraceRowsSchema = z.array(z.looseObject({ SinceMs: chNumber, Total: chNumber }));
/** Stops a count the results page has stopped waiting for. */
const LATE_TRACE_COUNT_MAX_SECONDS = 2;
const lateArrivalRowsSchema = z.array(z.looseObject({ TraceId: chString, WindowEndMs: chNumber }));
/** How far before a window was read a summary may be dated and still be written after it. */
const SUMMARY_WRITE_LAG_MS = 5 * 60 * 1000;
/** Goose 00154's column, read as NULL while the target lacks it (NO-HOLDS). */
const FIRST_ARRIVAL_COLUMN = { FirstSpanArrivedAtMs: "CAST(NULL AS Nullable(UInt64))" } as const;
const traceHeadlineRowsSchema = z.array(
  z.looseObject({ TraceId: chString, TraceName: chString, DurationMs: chNumber.nullable() }),
);
const traceCostRowsSchema = z.array(
  z.looseObject({ TraceId: chString, TotalCost: chNumber.nullable() }),
);

export class ClickHouseTraceExistenceRepository extends TraceExistenceRepository {
  /** `clickhouse` serves the reads over a declared tenant set; absent, those refuse by name. */
  static create(options: {
    resolveClient: TraceClickHouseResolver;
    clickhouse?: ClickHouseQueryClient;
  }): ClickHouseTraceExistenceRepository {
    return new ClickHouseTraceExistenceRepository(options.resolveClient, options.clickhouse);
  }

  private readonly logger: Pick<Logger, "warn"> = createLogger("langwatch:trace:existence");

  private constructor(
    private readonly resolveClient: TraceClickHouseResolver,
    private readonly clickhouse: ClickHouseQueryClient | undefined,
  ) {
    super();
  }

  async findExistingTraceIds({
    projectId,
    traceIds,
  }: {
    projectId: string;
    traceIds: readonly string[];
  }): Promise<string[]> {
    if (traceIds.length === 0) return [];
    const client = await this.resolveClient(projectId);
    try {
      const result = await client.query({
        query: `
              SELECT DISTINCT TraceId
              FROM trace_summaries
              WHERE TenantId = {tenantId:String}
                AND TraceId IN ({traceIds:Array(String)})
                {{idBound:trace_summaries.TraceId:traceIds}}
                AND ${withoutRemovedTraces("TenantId = {tenantId:String}")}
            `,
        query_params: { tenantId: projectId, traceIds: [...traceIds] },
        format: "JSONEachRow",
        // A ready index's miss means absent; a hit is still confirmed on the source.
        idBound: { onMiss: "none" },
      });
      const rows = traceIdRowsSchema.parse(await result.json());
      return rows.map((row) => row.TraceId);
    } catch (error) {
      this.logger.warn(
        {
          projectId,
          traceIdCount: traceIds.length,
          error,
        },
        "Failed to check trace existence in ClickHouse",
      );
      throw new Error("Failed to check which traces exist");
    }
  }

  /**
   * One statement per table over the whole set (`TenantId IN` plus `TraceId`, the sorting key's
   * prefix, so it prunes), each bounded by the id index: a miss the ready index has never seen
   * reads only the index. One organisation's projects, which the router requires of a set.
   */
  async findProjectsHoldingTrace({
    projectIds,
    traceId,
  }: {
    projectIds: readonly string[];
    traceId: string;
  }): Promise<string[]> {
    const tenantIds = [...new Set(projectIds)];
    const [firstTenantId] = tenantIds;
    if (firstTenantId === undefined) return [];
    const clickhouse = this.clickhouse;
    if (clickhouse === undefined) {
      throw new Error("No ClickHouse member was composed for a read over a tenant set");
    }
    const holdersIn = async (table: "trace_summaries" | "stored_spans") => {
      const result = await clickhouse.query({
        tenantId: firstTenantId,
        tenantIds,
        table,
        sql: `
          SELECT DISTINCT TenantId FROM ${table}
          WHERE TenantId IN ({tenantIds:Array(String)})
            AND TraceId = {traceId:String}
            {{idBound:${table}.TraceId:traceId}}
            AND ${withoutRemovedTraces("TenantId IN ({tenantIds:Array(String)})")}`,
        params: { tenantIds, traceId },
        // A ready index's miss means absent; a hit is still confirmed on the source.
        idBound: { onMiss: "none" },
      });
      return tenantIdRowsSchema.parse(result.rows).map((row) => row.TenantId);
    };
    const holders = await Promise.all([holdersIn("trace_summaries"), holdersIn("stored_spans")]);
    return [...new Set(holders.flat())];
  }

  /** The projects of a tenant set holding a trace whose latest removal is not a restore. */
  async findProjectsHoldingRemovedTraces({
    projectIds,
  }: {
    projectIds: readonly string[];
  }): Promise<string[]> {
    const tenantIds = [...new Set(projectIds)];
    const [firstTenantId] = tenantIds;
    if (firstTenantId === undefined) return [];
    const clickhouse = this.clickhouse;
    if (clickhouse === undefined) {
      throw new Error("No ClickHouse member was composed for a read over a tenant set");
    }
    const result = await clickhouse.query({
      tenantId: firstTenantId,
      tenantIds,
      table: "trace_removals",
      // ID_BOUND_SKIP: a scan of the small removals table, not a by-id read.
      sql: `SELECT DISTINCT TenantId FROM (${removedTraceKeys({ tenantPredicate: "TenantId IN ({tenantIds:Array(String)})" })})`,
      params: { tenantIds },
    });
    return tenantIdRowsSchema.parse(result.rows).map((row) => row.TenantId);
  }

  async findTraceCosts({
    projectId,
    traceIds,
    occurredAt,
  }: {
    projectId: string;
    traceIds: readonly string[];
    occurredAt: { from: number; to: number };
  }): Promise<TraceCost[]> {
    if (traceIds.length === 0) return [];
    const client = await this.resolveClient(projectId);
    const result = await client.query({
      // ID_BOUND_SKIP: bounded by the caller's own occurred-time range, not by id.
      query: `
          SELECT TraceId, TotalCost
          FROM trace_summaries
          WHERE TenantId = {tenantId:String}
            AND TraceId IN ({traceIds:Array(String)})
            AND OccurredAt >= fromUnixTimestamp64Milli({from:Int64})
            AND OccurredAt <= fromUnixTimestamp64Milli({to:Int64})
            AND (TenantId, TraceId, UpdatedAt) IN (
              SELECT TenantId, TraceId, max(UpdatedAt)
              FROM trace_summaries
              WHERE TenantId = {tenantId:String}
                AND TraceId IN ({traceIds:Array(String)})
              GROUP BY TenantId, TraceId
            )
        `,
      query_params: {
        tenantId: projectId,
        traceIds: [...traceIds],
        from: occurredAt.from,
        to: occurredAt.to,
      },
      format: "JSONEachRow",
    });
    return traceCostRowsSchema
      .parse(await result.json())
      .map((row) => ({ traceId: row.TraceId, totalCost: row.TotalCost }));
  }

  async findTraceHeadlines({
    projectId,
    traceIds,
  }: {
    projectId: string;
    traceIds: readonly string[];
  }): Promise<TraceHeadline[]> {
    if (traceIds.length === 0) return [];
    const client = await this.resolveClient(projectId);
    const result = await client.query({
      query: `
          SELECT
            TraceId,
            argMax(TraceName, UpdatedAt) AS TraceName,
            argMax(TotalDurationMs, UpdatedAt) AS DurationMs
          FROM trace_summaries
          WHERE TenantId = {tenantId:String}
            AND TraceId IN ({traceIds:Array(String)})
            {{idBound:trace_summaries.TraceId:traceIds}}
            AND ${withoutRemovedTraces("TenantId = {tenantId:String}")}
          GROUP BY TraceId
        `,
      query_params: { tenantId: projectId, traceIds: [...traceIds] },
      format: "JSONEachRow",
      // A ready index's miss means the trace is absent, so it has no headline.
      idBound: { onMiss: "none" },
    });
    return traceHeadlineRowsSchema.parse(await result.json()).map((row) => ({
      traceId: row.TraceId,
      name: row.TraceName || null,
      durationMs: row.DurationMs,
    }));
  }

  async findTraceStartTimes({
    projectId,
    traceIds,
    occurredAt,
  }: {
    projectId: string;
    traceIds: readonly string[];
    occurredAt: { from: number; to: number };
  }): Promise<TraceStartTime[]> {
    if (traceIds.length === 0) return [];
    const client = await this.resolveClient(projectId);
    const result = await client.query({
      // ID_BOUND_SKIP: bounded by the caller's own occurred-time range, not by id.
      query: `
          SELECT
            TraceId,
            tupleElement(Latest, 1) AS Version,
            tupleElement(Latest, 2) AS EarliestSpanStartMs,
            tupleElement(Latest, 3) AS OccurredAtMs
          FROM (
            SELECT
              TraceId,
              argMax(
                tuple(Version, EarliestSpanStartMs, toUnixTimestamp64Milli(OccurredAt)),
                UpdatedAt
              ) AS Latest
          FROM trace_summaries
          WHERE TenantId = {tenantId:String}
            AND TraceId IN ({traceIds:Array(String)})
            AND OccurredAt >= fromUnixTimestamp64Milli({from:Int64})
            AND OccurredAt <= fromUnixTimestamp64Milli({to:Int64})
          GROUP BY TraceId
          )
        `,
      query_params: {
        tenantId: projectId,
        traceIds: [...traceIds],
        from: occurredAt.from,
        to: occurredAt.to,
      },
      format: "JSONEachRow",
    });
    // OccurredAt is the frozen storage anchor (ADR-087); the span baseline is the start, except
    // on a row written before the split, or a trace with no span yet (baseline 0).
    return traceStartRowsSchema.parse(await result.json()).map((row) => ({
      traceId: row.TraceId,
      startedAt:
        isStorageAnchoredVersion(row.Version) && row.EarliestSpanStartMs > 0
          ? row.EarliestSpanStartMs
          : row.OccurredAtMs,
    }));
  }

  async countUsage({
    projectIds,
    since,
  }: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<TraceUsageCount> {
    const window = (column: string) =>
      since === undefined ? "" : `AND ${column} >= fromUnixTimestamp64Milli({since:Int64})`;
    const perProject = await Promise.all(
      [...new Set(projectIds)].map(async (projectId) => {
        const client = await this.resolveClient(projectId);
        const count = async (query: string) => {
          const result = await client.query({
            query,
            query_params:
              since === undefined ? { tenantId: projectId } : { tenantId: projectId, since },
            format: "JSONEachRow",
            clickhouse_settings: COUNT_SETTINGS,
            retryOnTimeout: false,
          });
          const [row] = totalRowsSchema.parse(await result.json());
          return Number.parseInt(row?.Total ?? "0", 10);
        };
        const [traces, spans] = await Promise.all([
          count(`
            SELECT toString(count(DISTINCT TraceId)) AS Total
            FROM trace_summaries
            WHERE TenantId = {tenantId:String}
              ${window("OccurredAt")}`),
          count(`
            SELECT toString(count()) AS Total
            FROM stored_spans
            WHERE TenantId = {tenantId:String}
              ${window("StartTime")}`),
        ]);
        return { traces, spans };
      }),
    );
    return {
      traces: perProject.reduce((sum, row) => sum + row.traces, 0),
      spans: perProject.reduce((sum, row) => sum + row.spans, 0),
    };
  }

  /**
   * One set statement per chunk of one organisation's projects, one chunk after another,
   * `OccurredAt` (the partition key) bounding the range. A trace re-folded into several summary
   * versions counts once; a project with no row counts zero.
   */
  async countTracesByProject({
    projectIds,
    since,
    until,
  }: {
    projectIds: readonly string[];
    since: number;
    until: number;
  }): Promise<TraceProjectCount[]> {
    const asked = [...new Set(projectIds)];
    if (asked.length === 0) return [];
    const clickhouse = this.clickhouse;
    if (clickhouse === undefined) {
      throw new Error("No ClickHouse member was composed for a read over a tenant set");
    }
    const counted = new Map<string, { Total: number; LastAtMs: number }>();
    for (let start = 0; start < asked.length; start += PROJECT_COUNT_CHUNK) {
      const tenantIds = asked.slice(start, start + PROJECT_COUNT_CHUNK);
      const [firstTenantId] = tenantIds;
      if (firstTenantId === undefined) break;
      const result = await clickhouse.query({
        tenantId: firstTenantId,
        tenantIds,
        table: "trace_summaries",
        // ID_BOUND_SKIP: a count over the caller's occurred-time range, not a by-id read.
        sql: `
          SELECT
            TenantId,
            count(DISTINCT TraceId) AS Total,
            toUnixTimestamp64Milli(max(OccurredAt)) AS LastAtMs
          FROM trace_summaries
          WHERE TenantId IN ({tenantIds:Array(String)})
            AND OccurredAt >= fromUnixTimestamp64Milli({since:Int64})
            AND OccurredAt < fromUnixTimestamp64Milli({until:Int64})
          GROUP BY TenantId`,
        params: { tenantIds, since, until },
      });
      for (const row of projectCountRowsSchema.parse(result.rows)) counted.set(row.TenantId, row);
    }
    return asked.map((projectId) => {
      const row = counted.get(projectId);
      const traces = row?.Total ?? 0;
      return { projectId, traces, lastTraceAt: traces === 0 ? null : (row?.LastAtMs ?? null) };
    });
  }

  /**
   * Summaries updated since then name the candidates; their first stored span decides.
   * A summary's own dates cannot: a log may set them (ADR-087) and a rebuild sets them again. A
   * write time includes our queue delay, so a trace just inside the limit can count as late.
   */
  async countLateTraces({ projectId, since, until }: LateTraceCountInput): Promise<number[]> {
    if (since.length === 0) return [];
    const client = await this.resolveClient(projectId);
    const result = await client.query({
      // ID_BOUND_SKIP: a count over when traces were stored, not a by-id read.
      query: `
        SELECT
          arrayJoin(arrayFilter(since -> ArrivedMs >= since, {since:Array(Int64)})) AS SinceMs,
          count() AS Total
        FROM (
          SELECT
            TraceId,
            toUnixTimestamp64Milli(min(CreatedAt)) AS ArrivedMs,
            toUnixTimestamp64Milli(argMin(StartTime, (CreatedAt, StartTime))) AS StartedMs
          FROM stored_spans
          WHERE TenantId = {tenantId:String}
            AND TraceId IN (
              SELECT TraceId
              FROM trace_summaries
              WHERE TenantId = {tenantId:String}
                AND UpdatedAt >= fromUnixTimestamp64Milli({earliest:Int64})
                AND toUnixTimestamp64Milli(UpdatedAt) - if(
                  EarliestSpanStartMs > 0,
                  toInt64(EarliestSpanStartMs),
                  toUnixTimestamp64Milli(OccurredAt)
                ) > {limitMs:Int64}
                AND ${withoutRemovedTraces("TenantId = {tenantId:String}")}
            )
          GROUP BY TraceId
          HAVING ArrivedMs >= {earliest:Int64}
            AND ArrivedMs < {until:Int64}
            AND ArrivedMs - StartedMs > {limitMs:Int64}
        )
        GROUP BY SinceMs`,
      query_params: {
        tenantId: projectId,
        since: [...new Set(since)],
        earliest: Math.min(...since),
        until,
        limitMs: LATE_TRACE_LIMIT_MS,
      },
      format: "JSONEachRow",
      clickhouse_settings: { max_execution_time: String(LATE_TRACE_COUNT_MAX_SECONDS) },
    });
    const totals = new Map(
      lateTraceRowsSchema.parse(await result.json()).map((row) => [row.SinceMs, row.Total]),
    );
    return since.map((from) => totals.get(from) ?? 0);
  }

  /**
   * A summary first written after its window was read. Its first span's arrival, or `CreatedAt`
   * when not stored, decides whether the trace is late or its summary was only rebuilt.
   */
  async findLateArrivals({ projectId, windows, limit }: LateArrivalsInput): Promise<LateArrival[]> {
    if (windows.length === 0) return [];
    const client = await this.resolveClient(projectId);
    const input = { table: "trace_summaries", columns: FIRST_ARRIVAL_COLUMN };
    const firstArrival = (await client.select?.(input)) ?? ClickHouseColumns.named(input);
    const result = await client.query({
      // ID_BOUND_SKIP: a list over when traces started and were stored, not a by-id read.
      query: `
        SELECT TraceId, tupleElement(ReadWindow, 2) AS WindowEndMs
        FROM (
          SELECT
            TraceId,
            StoredMs,
            StartedMs,
            ifNull(ArrivedMs, StoredMs) AS FirstMs,
            arrayJoin(arrayFilter(
              w -> OccurredMs >= tupleElement(w, 1) AND OccurredMs < tupleElement(w, 2)
                AND StoredMs >= tupleElement(w, 3) - {writeLagMs:Int64}
                AND FirstMs >= tupleElement(w, 3) - {queueMs:Int64}
                AND TraceId > tupleElement(w, 4),
              arrayZip(
                {starts:Array(Int64)}, {ends:Array(Int64)}, {reads:Array(Int64)},
                {afters:Array(String)}
              )
            )) AS ReadWindow
          FROM (
            SELECT
              TraceId,
              toInt64(min(FirstSpanArrivedAtMs)) AS ArrivedMs,
              toUnixTimestamp64Milli(min(CreatedAt)) AS StoredMs,
              toUnixTimestamp64Milli(argMax(OccurredAt, UpdatedAt)) AS OccurredMs,
              toInt64(argMax(EarliestSpanStartMs, UpdatedAt)) AS SpansFromMs,
              if(SpansFromMs > 0, SpansFromMs, OccurredMs) AS StartedMs
            FROM (
              SELECT
                TraceId, CreatedAt, UpdatedAt, OccurredAt, EarliestSpanStartMs, ${firstArrival}
              FROM trace_summaries
              WHERE TenantId = {tenantId:String}
                AND OccurredAt >= fromUnixTimestamp64Milli({fromMs:Int64})
                AND OccurredAt < fromUnixTimestamp64Milli({untilMs:Int64})
                AND CreatedAt >= fromUnixTimestamp64Milli({storedSinceMs:Int64})
                AND ${withoutRemovedTraces("TenantId = {tenantId:String}")}
            )
            GROUP BY TraceId
          )
        )
        WHERE FirstMs - StartedMs <= {limitMs:Int64}
        ORDER BY WindowEndMs, TraceId
        LIMIT {limit:UInt32}`,
      query_params: {
        tenantId: projectId,
        starts: windows.map((window) => window.startMs),
        ends: windows.map((window) => window.endMs),
        reads: windows.map((window) => window.readAtMs),
        afters: windows.map((window) => window.afterTraceId ?? ""),
        fromMs: Math.min(...windows.map((window) => window.startMs)),
        untilMs: Math.max(...windows.map((window) => window.endMs)),
        storedSinceMs: Math.min(...windows.map((window) => window.readAtMs)) - SUMMARY_WRITE_LAG_MS,
        writeLagMs: SUMMARY_WRITE_LAG_MS,
        queueMs: EVALUATION_QUEUE_ALLOWANCE_MS,
        limitMs: LATE_TRACE_LIMIT_MS,
        limit,
      },
      format: "JSONEachRow",
    });
    return lateArrivalRowsSchema
      .parse(await result.json())
      .map((row) => ({ traceId: row.TraceId, windowEndMs: row.WindowEndMs }));
  }

  /** Arrival times are the stored rows' write stamps; `SpanCount` counts each span id once. */
  async findTracePresence({
    projectId,
    traceId,
  }: {
    projectId: string;
    traceId: string;
  }): Promise<TracePresence[]> {
    const client = await this.resolveClient(projectId);
    const result = await client.query({
      query: `
        SELECT
          toUnixTimestamp64Milli(min(CreatedAt)) AS FirstSeenMs,
          toUnixTimestamp64Milli(max(UpdatedAt)) AS LastSeenMs,
          uniqExact(SpanId) AS SpanCount
        FROM stored_spans
        WHERE TenantId = {tenantId:String}
          AND TraceId = {traceId:String}
          {{idBound:stored_spans.TraceId:traceId}}
        GROUP BY TraceId`,
      query_params: { tenantId: projectId, traceId },
      format: "JSONEachRow",
      // A ready index's miss means absent; a hit is still confirmed on the source.
      idBound: { onMiss: "none" },
    });
    return presenceRowsSchema.parse(await result.json()).map((row) => ({
      traceId,
      projectId,
      firstSeenAt: row.FirstSeenMs,
      lastSeenAt: row.LastSeenMs,
      spanCount: row.SpanCount,
    }));
  }
}
