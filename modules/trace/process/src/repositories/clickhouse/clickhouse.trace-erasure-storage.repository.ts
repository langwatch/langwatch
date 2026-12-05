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
}
