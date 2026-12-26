import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import { EVENT_LOG_ERASURE_MAX_AGGREGATES, EventLogErasure } from "@langwatch/eventing/server";

import {
  TRACE_ERASURE_TABLES,
  TraceErasureStorageRepository,
} from "../../features/removal/repositories/trace-erasure-storage.repository.ts";
import { chunkTraceIds } from "../../features/removal/rules/trace-removal.rules.ts";

/** Trace's aggregates whose id is the trace id: the spans, and the evaluations sent with them. */
const TRACE_KEYED_AGGREGATE_TYPES = ["trace", "trace_collector_evaluation"] as const;

/**
 * Deletes a trace's rows from each trace-owned table, waiting for every replica, then erases the
 * trace-keyed aggregates' events through eventing's own operation, which owns the event log. Any
 * number of traces may be asked for: each pass takes as many as one event-log erase names.
 */
export class ClickHouseTraceErasureStorageRepository extends TraceErasureStorageRepository {
  readonly #clickhouse: ClickHouseQueryClient;
  readonly #eventLog: EventLogErasure;

  private constructor(clickhouse: ClickHouseQueryClient) {
    super();
    this.#clickhouse = clickhouse;
    this.#eventLog = EventLogErasure.create({ client: clickhouse });
  }

  static create(clickhouse: ClickHouseQueryClient): ClickHouseTraceErasureStorageRepository {
    return new ClickHouseTraceErasureStorageRepository(clickhouse);
  }

  async eraseTraces({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<void> {
    for (const chunk of chunkTraceIds(traceIds, EVENT_LOG_ERASURE_MAX_AGGREGATES)) {
      await this.#eraseChunk({ tenantId, traceIds: chunk });
    }
  }

  async countRows({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<Map<string, number>> {
    const totals = new Map<string, number>();
    for (const chunk of chunkTraceIds(traceIds, EVENT_LOG_ERASURE_MAX_AGGREGATES)) {
      for (const [traceId, rows] of await this.#countChunk({ tenantId, traceIds: chunk })) {
        totals.set(traceId, (totals.get(traceId) ?? 0) + rows);
      }
    }
    return totals;
  }

  async #eraseChunk({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: string[];
  }): Promise<void> {
    const params = { tenantId, traceIds };
    for (const table of TRACE_ERASURE_TABLES) {
      await this.#clickhouse.command({
        tenantId,
        table,
        kind: "write",
        sql: `ALTER TABLE ${table} DELETE WHERE TenantId = {tenantId:String} AND TraceId IN {traceIds:Array(String)}`,
        params,
        settings: { mutations_sync: 2 },
      });
    }
    for (const aggregateType of TRACE_KEYED_AGGREGATE_TYPES) {
      await this.#eventLog.eraseAggregates({ tenantId, aggregateType, aggregateIds: traceIds });
    }
  }

  /** Each trace's rows, one entry per table or event stream that still has any. */
  async #countChunk({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: string[];
  }): Promise<[string, number][]> {
    const params = { tenantId, traceIds };
    const counted = await Promise.all([
      ...TRACE_ERASURE_TABLES.map(async (table) => {
        const { rows } = await this.#clickhouse.query<{ traceId: string; total: string | number }>({
          tenantId,
          table,
          // ID_BOUND_SKIP: a row left behind can be of any age, and may be missing from the index.
          sql: `SELECT TraceId AS traceId, count() AS total FROM ${table} WHERE TenantId = {tenantId:String} AND TraceId IN {traceIds:Array(String)} GROUP BY TraceId`,
          params,
        });
        return new Map(rows.map((row) => [row.traceId, Number(row.total)]));
      }),
      ...TRACE_KEYED_AGGREGATE_TYPES.map((aggregateType) =>
        this.#eventLog.countEvents({ tenantId, aggregateType, aggregateIds: traceIds }),
      ),
    ]);
    return counted.flatMap((perTrace) => [...perTrace]);
  }
}
