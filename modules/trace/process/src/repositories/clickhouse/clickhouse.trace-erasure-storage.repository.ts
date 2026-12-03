import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import { EventLogErasure } from "@langwatch/eventing/server";

import {
  TRACE_ERASURE_TABLES,
  TraceErasureStorageRepository,
} from "../../features/removal/repositories/trace-erasure-storage.repository.ts";

/** The trace aggregate's type in the event log; its id is the trace id. */
const TRACE_AGGREGATE_TYPE = "trace";

/**
 * Deletes a trace's rows from each trace-owned table, waiting for every replica, then erases the
 * trace aggregates' events through eventing's own operation, which owns the event log.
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
    await this.#eventLog.eraseAggregates({
      tenantId,
      aggregateType: TRACE_AGGREGATE_TYPE,
      aggregateIds: traceIds,
    });
  }
}
