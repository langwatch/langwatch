/**
 * The most statements a managed service runs at once, and one process's share of it. The service
 * sets the limit by plan and refuses the next statement at once (Code 202); it never queues it.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import { deriveFleetPoolCeiling, type PoolSizingInput } from "./pool.ts";

/** Reads the limits on the caller and on all users together; 0 where the server sets none. */
export const QUERY_LIMIT_QUERY =
  "SELECT name, value AS max FROM system.settings " +
  "WHERE name IN ('max_concurrent_queries_for_all_users', 'max_concurrent_queries_for_user')";

/**
 * Reads the limits on the whole server, which refuse a statement the same way. Asked apart: a
 * service may refuse this table, and the limits above still count then.
 */
export const SERVER_QUERY_LIMIT_QUERY =
  "SELECT name, value AS max FROM system.server_settings WHERE name IN " +
  "('max_concurrent_queries', 'max_concurrent_select_queries', 'max_concurrent_insert_queries')";

/** Sent at once to a managed server whose limit is not known yet: one read, one insert. */
export const MANAGED_SERVER_STARTING_STATEMENTS = 2;

/** What one server runs at once, by kind; a kind it sets no limit on is absent. */
export interface StatementLimits {
  /** Reads and inserts together: the lowest limit on the user, on all users and on the server. */
  total?: number | undefined;
  read?: number | undefined;
  insert?: number | undefined;
}

/** Which statements each limit counts. */
const KIND_OF_LIMIT: ReadonlyMap<unknown, keyof StatementLimits> = new Map([
  ["max_concurrent_queries_for_all_users", "total"],
  ["max_concurrent_queries_for_user", "total"],
  ["max_concurrent_queries", "total"],
  ["max_concurrent_select_queries", "read"],
  ["max_concurrent_insert_queries", "insert"],
]);

/** The limits in the answers to the queries above, each for the statements it counts. */
export function statementLimitsOf(rows: readonly unknown[]): StatementLimits {
  const limits: StatementLimits = {};
  for (const row of rows) {
    if (typeof row !== "object" || row === null || !("name" in row) || !("max" in row)) continue;
    const kind = KIND_OF_LIMIT.get(row.name);
    const max = Number(row.max);
    if (kind === undefined || !Number.isInteger(max) || max <= 0) continue;
    limits[kind] = Math.min(limits[kind] ?? max, max);
  }
  return limits;
}

/** What one process sends a managed server at once; a kind without a limit of its own is absent. */
export interface ManagedStatementShare {
  total: number;
  read?: number | undefined;
  insert?: number | undefined;
}

/**
 * One process's share of each limit: 70% of what the `nodes` run together, by the processes
 * `CLICKHOUSE_CLIENT_REPLICAS` counts, at most what the deployment configured. The service picks
 * each connection's node, so a node full by chance refuses (202), which is retried (ADR-114).
 */
export function managedStatementShare({
  configured,
  limits,
  nodes = 1,
  fleet,
}: {
  configured: number;
  limits: StatementLimits;
  nodes?: number | undefined;
  fleet?: Pick<PoolSizingInput, "replicas" | "clientsPerProcess"> | undefined;
}): ManagedStatementShare {
  const shareOf = (limit: number): number =>
    deriveFleetPoolCeiling({
      replicas: fleet?.replicas ?? 1,
      clientsPerProcess: fleet?.clientsPerProcess,
      serverMaxConcurrentQueries: limit,
      serverNodes: nodes,
    }) ?? 1;
  const { total, read, insert } = limits;
  return {
    total:
      total === undefined
        ? configured
        : Math.min(configured, Math.max(MANAGED_SERVER_STARTING_STATEMENTS, shareOf(total))),
    ...(read === undefined ? {} : { read: shareOf(read) }),
    ...(insert === undefined ? {} : { insert: shareOf(insert) }),
  };
}
