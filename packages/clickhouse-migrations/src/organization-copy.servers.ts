/**
 * What the copy asks its servers first: that they are two databases, and a managed one's replicas.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { MANAGED_SERVER_CLUSTER } from "@langwatch/clickhouse-client";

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

/**
 * A managed target's own cluster and its replicas, which a majority is counted from. The name is
 * the service's, never `CLICKHOUSE_CLUSTER`, which is the shared server's.
 */
export async function findManagedCopyTarget({
  client,
}: {
  client: Pick<ClickHouseClient, "query">;
}): Promise<{ targetCluster: string; targetReplicas: number }> {
  const result = await client.query({
    query:
      "SELECT toUInt32(uniqExact(replica_num)) AS replicas FROM system.clusters WHERE cluster = {cluster:String}",
    query_params: { cluster: MANAGED_SERVER_CLUSTER },
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ replicas: number | string }>();
  const replicas = Number(row?.replicas ?? 0);
  if (replicas < 1) {
    throw new Error(`The managed ClickHouse names no cluster "${MANAGED_SERVER_CLUSTER}"`);
  }
  return { targetCluster: MANAGED_SERVER_CLUSTER, targetReplicas: replicas };
}
