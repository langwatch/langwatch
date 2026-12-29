import type { ClickHouseClient } from "@clickhouse/client";

/**
 * Drops every partition that holds one tenant's rows and no other's. A test that stores rows of
 * many weeks calls it once done: suites share a database, where each partition left behind slows
 * every later mutation.
 */
export async function dropPartitionsOfTenant({
  client,
  tenantId,
}: {
  /** Bound to the database the test wrote to. */
  client: ClickHouseClient;
  tenantId: string;
}): Promise<void> {
  const tables = await rowsOf<{ name: string }>({
    client,
    query: `
      SELECT name FROM system.tables
      WHERE database = currentDatabase() AND engine LIKE '%MergeTree' AND partition_key != ''
        AND name IN (
          SELECT table FROM system.columns WHERE database = currentDatabase() AND name = 'TenantId'
        )
    `,
  });
  for (const { name } of tables) {
    const partitions = await rowsOf<{ id: string }>({
      client,
      query: `
        SELECT _partition_id AS id FROM \`${name}\`
        GROUP BY id HAVING countIf(TenantId != {tenantId:String}) = 0
      `,
      tenantId,
    });
    if (partitions.length === 0) continue;
    const drops = partitions.map(({ id }) => `DROP PARTITION ID '${id}'`).join(", ");
    await client.command({ query: `ALTER TABLE \`${name}\` ${drops}` });
  }
}

async function rowsOf<Row>({
  client,
  query,
  tenantId = "",
}: {
  client: ClickHouseClient;
  query: string;
  tenantId?: string;
}): Promise<Row[]> {
  const answer = await client.query({
    query,
    query_params: { tenantId },
    format: "JSONEachRow",
  });
  return answer.json<Row>();
}
