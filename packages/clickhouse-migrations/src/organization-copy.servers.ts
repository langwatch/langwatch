/**
 * The check that the copy never writes into the database it reads. Spec:
 * specs/private-dataplane/clickhouse-organization-copy.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";

/**
 * Refuses when the source and the target are one database on one server, which a host known by
 * two names hides from the URL check. Runs before the target is migrated or written.
 */
export async function assertDistinctCopyServers({
  source,
  target,
  sourceDatabase,
  targetDatabase,
}: {
  source: Pick<ClickHouseClient, "query">;
  target: Pick<ClickHouseClient, "query">;
  sourceDatabase: string;
  targetDatabase: string;
}): Promise<void> {
  const idOf = async (client: Pick<ClickHouseClient, "query">) => {
    const result = await client.query({
      query: "SELECT toString(serverUUID()) AS id",
      format: "JSONEachRow",
    });
    const [row] = await result.json<{ id: string }>();
    return row?.id ?? "";
  };
  const [sourceId, targetId] = await Promise.all([idOf(source), idOf(target)]);
  if (sourceId !== "" && sourceId === targetId && sourceDatabase === targetDatabase) {
    throw new Error("The copy target is the shared database itself: refusing to touch it");
  }
}
