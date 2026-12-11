import type { ClickHouseClient } from "@clickhouse/client";

/** An empty `trace_removals` with the columns the read fence reads, beside a hand-made table. */
export async function createTraceRemovalsTable(client: ClickHouseClient): Promise<void> {
  await client.command({
    query: `
      CREATE TABLE IF NOT EXISTS trace_removals (
        TenantId String, TraceId String, State LowCardinality(String), UpdatedAt DateTime64(3)
      ) ENGINE = ReplacingMergeTree(UpdatedAt) ORDER BY (TenantId, TraceId)
    `,
  });
}
