/**
 * The most statements a managed service runs at once, and one process's share of it. The service
 * sets the limit by plan and refuses the next statement at once (Code 202); it never queues it.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import { deriveFleetPoolCeiling, type PoolSizingInput } from "./pool.ts";

/** Reads the limits on the caller and on all users together; 0 where the server sets none. */
export const QUERY_LIMIT_QUERY =
  "SELECT value AS max FROM system.settings " +
  "WHERE name IN ('max_concurrent_queries_for_all_users', 'max_concurrent_queries_for_user')";

/**
 * Reads the limits on the whole server, which refuse a statement the same way. Asked apart: a
 * service may refuse this table, and the limits above still count then.
 */
export const SERVER_QUERY_LIMIT_QUERY =
  "SELECT value AS max FROM system.server_settings WHERE name IN " +
  "('max_concurrent_queries', 'max_concurrent_select_queries', 'max_concurrent_insert_queries')";

/** Sent at once to a managed server whose limit is not known yet: one read, one insert. */
export const MANAGED_SERVER_STARTING_STATEMENTS = 2;

/** The lowest limit in the answers to the queries above; undefined where the server sets none. */
export function queryLimitOf(rows: readonly unknown[]): number | undefined {
  const limits = rows
    .map((row) =>
      typeof row === "object" && row !== null && "max" in row ? Number(row.max) : Number.NaN,
    )
    .filter((limit) => Number.isInteger(limit) && limit > 0);
  return limits.length === 0 ? undefined : Math.min(...limits);
}

/**
 * One process's share of the limit, by the same rule as the shared server's pool, and never above
 * what the deployment configured. `CLICKHOUSE_CLIENT_REPLICAS` says how many processes share it;
 * unset, the process counts itself alone. `CLICKHOUSE_SERVER_NODES` counts the shared server's.
 */
export function managedStatementShare({
  configured,
  limit,
  fleet,
}: {
  configured: number;
  limit: number | undefined;
  fleet?: Pick<PoolSizingInput, "replicas" | "clientsPerProcess"> | undefined;
}): number {
  if (limit === undefined) return configured;
  const share = deriveFleetPoolCeiling({
    replicas: fleet?.replicas ?? 1,
    clientsPerProcess: fleet?.clientsPerProcess,
    serverMaxConcurrentQueries: limit,
  });
  return Math.min(configured, Math.max(MANAGED_SERVER_STARTING_STATEMENTS, share ?? 0));
}
