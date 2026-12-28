/** The rows a removal suite seeds in ClickHouse as ingestion leaves them, and reads back. */
import type { ClickHouseClient } from "@clickhouse/client";
import { withoutRemovedTraces } from "@langwatch/clickhouse-client";
import { nanoid } from "nanoid";

export class TraceRemovalStorage {
  constructor(private readonly ch: ClickHouseClient) {}

  /** Each trace's summary, a span and its own event. */
  async seedTraces({
    projectId,
    traceIds,
    userId = "someone-else",
    occurredAt = Date.now(),
  }: {
    projectId: string;
    traceIds: readonly string[];
    userId?: string;
    occurredAt?: number;
  }): Promise<void> {
    const at = new Date(occurredAt).toISOString();
    const keys = (traceId: string) => ({
      ProjectionId: `proj-${nanoid()}`,
      TenantId: projectId,
      TraceId: traceId,
      CreatedAt: at,
      UpdatedAt: at,
    });
    await this.insert(
      "trace_summaries",
      traceIds.map((traceId) => ({
        ...keys(traceId),
        Version: "v1",
        Attributes: { "langwatch.user_id": userId },
        OccurredAt: at,
        ComputedInput: `Find the order for jane@acme.com (${traceId})`,
        ComputedOutput: "Here is the order",
        SpanCount: 1,
        LastEventOccurredAt: at,
      })),
    );
    await this.insert(
      "stored_spans",
      traceIds.map((traceId) => ({
        ...keys(traceId),
        SpanId: `span-${traceId}`,
        StartTime: at,
        EndTime: at,
        DurationMs: 1,
        SpanName: "llm",
        SpanKind: 1,
        ServiceName: "test",
        StatusCode: 1,
        ScopeName: "test",
      })),
    );
    await this.seedEvents({
      tenantId: projectId,
      aggregateType: "trace",
      aggregateIds: traceIds,
      occurredAt,
    });
  }

  async seedEvents({
    tenantId,
    aggregateType,
    aggregateIds,
    occurredAt = Date.now(),
  }: {
    tenantId: string;
    aggregateType: string;
    aggregateIds: readonly string[];
    occurredAt?: number;
  }): Promise<void> {
    await this.insert(
      "event_log",
      aggregateIds.map((aggregateId) => ({
        TenantId: tenantId,
        IdempotencyKey: `key-${nanoid()}`,
        AggregateType: aggregateType,
        AggregateId: aggregateId,
        EventId: `event-${nanoid()}`,
        EventType: `lw.test.${aggregateType}`,
        EventVersion: "v1",
        EventTimestamp: occurredAt,
        EventOccurredAt: occurredAt,
        EventPayload: "{}",
      })),
    );
  }

  countRows({
    table,
    projectId,
    traceIds,
  }: {
    table: "trace_summaries" | "stored_spans";
    projectId: string;
    traceIds: readonly string[];
  }): Promise<number> {
    return this.count({
      sql: `SELECT count() AS n FROM ${table} WHERE TenantId = {tenantId:String} AND TraceId IN {traceIds:Array(String)}`,
      params: { tenantId: projectId, traceIds: [...traceIds] },
    });
  }

  countEvents({
    tenantId,
    aggregateType,
    aggregateIds,
  }: {
    tenantId: string;
    aggregateType: string;
    aggregateIds: readonly string[];
  }): Promise<number> {
    return this.count({
      sql: `SELECT count() AS n FROM event_log WHERE TenantId = {tenantId:String} AND AggregateType = {aggregateType:String} AND AggregateId IN {aggregateIds:Array(String)}`,
      params: { tenantId, aggregateType, aggregateIds: [...aggregateIds] },
    });
  }

  /** The deletes the server was ever sent on this table for these traces. */
  countDeletes({
    table,
    traceIds,
  }: {
    table: "trace_summaries" | "stored_spans";
    traceIds: readonly string[];
  }): Promise<number> {
    return this.count({
      sql: "SELECT count() AS n FROM system.mutations WHERE database = currentDatabase() AND table = {table:String} AND multiSearchAny(command, {traceIds:Array(String)})",
      params: { table, traceIds: [...traceIds] },
    });
  }

  /** Index rows with no event behind them, as an erase leaves when only its second delete fails. */
  async seedIndexedEvents({
    tenantId,
    aggregateType,
    aggregateIds,
  }: {
    tenantId: string;
    aggregateType: string;
    aggregateIds: readonly string[];
  }): Promise<void> {
    const at = Date.now();
    await this.insert(
      "event_log_id_index",
      aggregateIds.map((aggregateId) => ({
        TenantId: tenantId,
        AggregateType: aggregateType,
        AggregateId: aggregateId,
        FromAt: at,
        ToAt: at,
        _retention_days: 65_535,
      })),
    );
  }

  countIndexedEvents({
    tenantId,
    aggregateType,
    aggregateIds,
  }: {
    tenantId: string;
    aggregateType: string;
    aggregateIds: readonly string[];
  }): Promise<number> {
    return this.count({
      sql: `SELECT count() AS n FROM event_log_id_index WHERE TenantId = {tenantId:String} AND AggregateType = {aggregateType:String} AND AggregateId IN {aggregateIds:Array(String)}`,
      params: { tenantId, aggregateType, aggregateIds: [...aggregateIds] },
    });
  }

  /** Of these traces, the ones a read with the removed-trace anti-join still answers. */
  async readable({
    projectId,
    traceIds,
  }: {
    projectId: string;
    traceIds: readonly string[];
  }): Promise<string[]> {
    const result = await this.ch.query({
      query: `SELECT DISTINCT TraceId AS traceId FROM trace_summaries WHERE TenantId = {tenantId:String} AND TraceId IN {traceIds:Array(String)} AND ${withoutRemovedTraces("TenantId = {tenantId:String}")}`,
      query_params: { tenantId: projectId, traceIds: [...traceIds] },
      format: "JSONEachRow",
    });
    const rows = await result.json<{ traceId: string }>();
    return rows.map((row) => row.traceId).toSorted();
  }

  /** Runs the merge a background merge may run at any time: one row per sort key is left. */
  async mergeRemovals(): Promise<void> {
    await this.ch.command({ query: "OPTIMIZE TABLE trace_removals FINAL" });
  }

  /** Meters each trace as ingestion does, under an organization of its own. */
  async billTraces({
    projectId,
    traceIds,
  }: {
    projectId: string;
    traceIds: readonly string[];
  }): Promise<string> {
    const organizationId = `org-billed-${nanoid()}`;
    const at = new Date().toISOString();
    const keys = { OrganizationId: organizationId, TenantId: projectId };
    await this.insert(
      "billable_events",
      traceIds.map((traceId) => ({
        ...keys,
        EventId: `event-${nanoid()}`,
        EventType: "lw.obs.trace.span_received",
        DeduplicationKey: `${projectId}:${traceId}`,
        EventTimestamp: at,
      })),
    );
    await this.insert(
      "usage_trace_meter",
      traceIds.map((TraceId) => ({ ...keys, Month: `${at.slice(0, 7)}-01`, TraceId })),
    );
    return organizationId;
  }

  /** What the invoice and the usage page count: entitlement's two meter tables. */
  async billedUsage(organizationId: string): Promise<{ events: number; traces: number }> {
    const billed = (columns: string, table: string) =>
      this.count({
        sql: `SELECT countDistinct(${columns}) AS n FROM ${table} WHERE OrganizationId = {organizationId:String}`,
        params: { organizationId },
      });
    return {
      events: await billed("DeduplicationKeyHash", "billable_events"),
      traces: await billed("TenantId, TraceId", "usage_trace_meter"),
    };
  }

  private async count({
    sql,
    params,
  }: {
    sql: string;
    params: Record<string, unknown>;
  }): Promise<number> {
    const result = await this.ch.query({
      query: sql,
      query_params: params,
      format: "JSONEachRow",
    });
    const [row] = await result.json<{ n: string }>();
    return Number(row?.n ?? 0);
  }

  private async insert(table: string, values: Record<string, unknown>[]): Promise<void> {
    await this.ch.insert({
      table,
      values,
      format: "JSONEachRow",
      clickhouse_settings: {
        async_insert: 0,
        wait_for_async_insert: 0,
        date_time_input_format: "best_effort",
      },
    });
  }
}
