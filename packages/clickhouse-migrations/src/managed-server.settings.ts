/**
 * Whether a managed server knows the settings the app names on every statement there.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { MANAGED_SERVER_QUERY_SETTINGS } from "@langwatch/clickhouse-client";

/** The settings the server has not heard of: it would refuse every statement that names one. */
export async function settingsUnknownToManagedServer({
  client,
}: {
  client: Pick<ClickHouseClient, "query">;
}): Promise<string[]> {
  const names = Object.keys(MANAGED_SERVER_QUERY_SETTINGS);
  const result = await client.query({
    query: "SELECT name FROM system.settings WHERE name IN {names:Array(String)}",
    query_params: { names },
    format: "JSONEachRow",
  });
  const known = new Set((await result.json<{ name: string }>()).map(({ name }) => name));
  return names.filter((name) => !known.has(name));
}
