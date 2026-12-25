import type { ClickHouseClient } from "@clickhouse/client";

/**
 * Stops merges in `database` from deleting rows past their table's retention, so a test row with a
 * fixed date stays however old it gets. A test of the deletion itself turns it back on with
 * `SYSTEM START TTL MERGES <table>`. Spec: specs/ci/package-suite-integration-lane.feature
 */
export async function keepExpiredTestRows({
  client,
  database,
}: {
  client: ClickHouseClient;
  database: string;
}): Promise<void> {
  const result = await client.query({
    query:
      "SELECT name FROM system.tables WHERE database = {database:String} AND engine LIKE '%MergeTree'",
    query_params: { database },
    format: "JSONEachRow",
  });
  const tables = await result.json<{ name: string }>();
  await Promise.all(
    tables.map(({ name }) =>
      client.command({ query: `SYSTEM STOP TTL MERGES \`${database}\`.\`${name}\`` }),
    ),
  );
}
