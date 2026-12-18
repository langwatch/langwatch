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

/**
 * Why the table the target reads over the native protocol is not proven to be the source's own
 * table, by the id each server gives it, or undefined when they agree. A missing or zero id (an
 * Ordinary database) proves nothing, so it is refused.
 */
export function sourceIdentityRefusal({
  table,
  address,
  direct,
  remote,
}: {
  table: string;
  /** The native address the target dials; never carries a password. */
  address: string;
  direct: string | undefined;
  remote: string | undefined;
}): string | undefined {
  const zero = "00000000-0000-0000-0000-000000000000";
  if (direct === undefined || direct === zero) {
    return `The source gives ${table} no id, so the copy cannot prove the target reads it at ${address}: move the source database to the Atomic engine`;
  }
  if (direct === remote) return undefined;
  if (remote === undefined) {
    return `The target finds no ${table} at ${address}, so it reaches another server than the source: check CLICKHOUSE_COPY_SOURCE_ADDRESS`;
  }
  return `The target reads ${table} at ${address} from another server than the source (id ${remote}, the source's is ${direct}): check CLICKHOUSE_COPY_SOURCE_ADDRESS`;
}
