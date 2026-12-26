import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import { EventLogKeys } from "@langwatch/eventing/server";

import {
  type RecordedSpanRef,
  recordedSpanKey,
  TraceRecordedSpanRepository,
} from "../../features/ingestion/repositories/trace-recorded-span.repository.ts";

/** Asks the event log through eventing's own operation, which owns the table. */
export class ClickHouseTraceRecordedSpanRepository extends TraceRecordedSpanRepository {
  readonly #keys: EventLogKeys;

  private constructor(clickhouse: ClickHouseQueryClient) {
    super();
    this.#keys = EventLogKeys.create({ client: clickhouse });
  }

  static create(clickhouse: ClickHouseQueryClient): ClickHouseTraceRecordedSpanRepository {
    return new ClickHouseTraceRecordedSpanRepository(clickhouse);
  }

  async findRecordedAts({
    tenantId,
    spans,
  }: {
    tenantId: string;
    spans: readonly RecordedSpanRef[];
  }): Promise<ReadonlyMap<string, readonly number[]>> {
    return this.#keys.findOccurredAts({
      tenantId,
      aggregateType: "trace",
      aggregateIds: [...new Set(spans.map(({ traceId }) => traceId))],
      idempotencyKeys: spans.map((span) => recordedSpanKey({ tenantId, ...span })),
    });
  }
}
