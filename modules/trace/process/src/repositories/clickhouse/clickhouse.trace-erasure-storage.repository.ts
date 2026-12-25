import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import { EventLogErasure } from "@langwatch/eventing/server";

import {
  TRACE_ERASURE_TABLES,
  TraceErasureStorageRepository,
} from "../../features/removal/repositories/trace-erasure-storage.repository.ts";

/** Trace's aggregates whose id is the trace id: the spans, and the evaluations sent with them. */
const TRACE_KEYED_AGGREGATE_TYPES = ["trace", "trace_collector_evaluation"] as const;

/**
 * Deletes a trace's rows from each trace-owned table, waiting for every replica, then erases the
 * trace-keyed aggregates' events through eventing's own operation, which owns the event log.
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
    if (traceIds.length === 0) return;
    const params = { tenantId, traceIds: [...traceIds] };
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

  async countRows({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<Map<string, number>> {
    if (traceIds.length === 0) return new Map();
    const params = { tenantId, traceIds: [...traceIds] };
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
    const totals = new Map<string, number>();
    for (const [traceId, rows] of counted.flatMap((perTrace) => [...perTrace])) {
      totals.set(traceId, (totals.get(traceId) ?? 0) + rows);
    }
    return totals;
  }
}
