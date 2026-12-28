/**
 * What the copy asks its servers first: that they are two databases, a managed one's replicas,
 * and how each is told to take a repeated insert.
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

/** The one setting ClickHouse 26.2 and newer reads to decide whether a repeat is dropped. */
const DEDUPLICATE_INSERT = "deduplicate_insert";

async function knowsDeduplicateInsert(client: Pick<ClickHouseClient, "query">): Promise<boolean> {
  const result = await client.query({
    query: "SELECT toUInt32(count()) AS known FROM system.settings WHERE name = {name:String}",
    query_params: { name: DEDUPLICATE_INSERT },
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ known: number | string }>();
  return Number(row?.known ?? 0) > 0;
}

/** What makes a server take an insert equal to an earlier one instead of dropping it. */
export interface RepeatSettings {
  insert_deduplicate: 0;
  deduplicate_insert?: "disable";
}

/** The source cannot tell the target to take a repeated insert, so a repeated push loses rows. */
export class RepeatedPushUnsafeError extends Error {
  readonly code = "repeated_push_unsafe";

  constructor() {
    super(
      `The source ClickHouse has no "${DEDUPLICATE_INSERT}" setting and the target needs it: a repeated copy would delete rows and drop the insert that replaces them. Upgrade the source to ClickHouse 26.2 or newer first`,
    );
    this.name = "RepeatedPushUnsafeError";
  }
}

/**
 * The settings each server's statements carry, so a copy that runs again writes the rows it has
 * just deleted. From 26.2 `insert_deduplicate` alone is ignored; an older server refuses the newer
 * name. A push whose source cannot name it to a target that needs it is refused.
 */
export async function repeatSettingsOf({
  source,
  target,
  push,
}: {
  source: Pick<ClickHouseClient, "query">;
  target: Pick<ClickHouseClient, "query">;
  push: boolean;
}): Promise<Record<"source" | "target", RepeatSettings>> {
  const [sourceKnows, targetKnows] = await Promise.all([
    knowsDeduplicateInsert(source),
    knowsDeduplicateInsert(target),
  ]);
  if (push && targetKnows && !sourceKnows) throw new RepeatedPushUnsafeError();
  const settingsFor = (known: boolean): RepeatSettings => ({
    insert_deduplicate: 0,
    ...(known ? { [DEDUPLICATE_INSERT]: "disable" as const } : {}),
  });
  return { source: settingsFor(sourceKnows), target: settingsFor(targetKnows) };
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
