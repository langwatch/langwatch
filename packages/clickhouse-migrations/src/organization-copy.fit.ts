/**
 * What has to hold on the target before a copy deletes or writes a row there: the copied rows fit
 * beside the old ones, which stay on disk until a merge, and no table refuses the delete.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";

import { everyReplicaOf, rowsOf } from "./organization-copy.replicas.ts";

const REPLICA = "concat(hostName(), ' ', toString(serverUUID()))";
const GIB = 1024 ** 3;

export class CopyDoesNotFitError extends Error {
  readonly code = "copy_does_not_fit";

  constructor(reason: string) {
    super(`The copy did not start: ${reason}`);
    this.name = "CopyDoesNotFitError";
  }
}

interface CopyTarget {
  readonly client: Pick<ClickHouseClient, "query">;
  readonly database: string;
  readonly cluster: string | undefined;
}

/** `DELETE FROM` is refused by a table with a projection, after others were deleted from. */
export async function assertDeletable({
  target: { client, database },
  tables,
}: {
  target: CopyTarget;
  tables: readonly string[];
}): Promise<void> {
  const rows = await rowsOf<{ table: string }>({
    client,
    query: `SELECT DISTINCT table FROM system.projections
      WHERE database = {database:String} AND has({tables:Array(String)}, table) ORDER BY table`,
    params: { database, tables: [...tables] },
  });
  if (rows.length === 0) return;
  const names = rows.map(({ table }) => table).join(", ");
  throw new CopyDoesNotFitError(`the target has a projection on ${names}, so no row is deleted`);
}

/** What the organization's stored rows take on the source's disk, by each table's average row. */
export async function bytesOf({
  client,
  database,
  rowsByTable,
}: {
  client: Pick<ClickHouseClient, "query">;
  database: string;
  rowsByTable: ReadonlyMap<string, number>;
}): Promise<number> {
  const stored = await rowsOf<{ table: string; perRow: number }>({
    client,
    query: `SELECT table, sum(bytes_on_disk) / sum(rows) AS perRow FROM system.parts
      WHERE database = {database:String} AND active AND rows > 0
        AND has({tables:Array(String)}, table) GROUP BY table`,
    params: { database, tables: [...rowsByTable.keys()] },
  });
  const perRow = new Map(stored.map((row) => [row.table, row.perRow]));
  let bytes = 0;
  for (const [table, rows] of rowsByTable) bytes += rows * (perRow.get(table) ?? 0);
  return bytes;
}

/** Throws where a replica would be left with less than `minFreePercent` of its disk. */
export async function assertFits({
  target,
  tables,
  bytes,
  minFreePercent,
}: {
  target: CopyTarget;
  tables: readonly string[];
  bytes: number;
  minFreePercent: number;
}): Promise<void> {
  const disks = await disksOf({ target, tables });
  const full = disks.filter(({ free, total }) => free - bytes < (total * minFreePercent) / 100);
  if (full.length === 0) return;
  const gib = (size: number) => (size / GIB).toFixed(1);
  const names = full.map(
    ({ replica, free, total }) => `${replica} has ${gib(free)} of ${gib(total)} GiB free`,
  );
  throw new CopyDoesNotFitError(
    `it needs ${gib(bytes)} GiB and must leave ${minFreePercent}% free, and ${names.join(", ")}. --min-free-disk-percent sets what it leaves`,
  );
}

/** On each replica, the fullest of the first volumes the tables write to: never a cold one. */
async function disksOf({
  target: { client, database, cluster },
  tables,
}: {
  target: CopyTarget;
  tables: readonly string[];
}): Promise<{ replica: string; free: number; total: number }[]> {
  const everywhere = (table: string) => everyReplicaOf({ cluster, table });
  const rows = await rowsOf<{ replica: string; free: number; total: number }>({
    client,
    query: `SELECT replica, min(space) AS free, argMin(size, space) AS total FROM (
        SELECT volumes.replica AS replica, sum(disks.space) AS space, sum(disks.size) AS size
        FROM (
          SELECT ${REPLICA} AS replica, policy_name AS policy, arrayJoin(disks) AS disk
          FROM ${everywhere("system.storage_policies")}
          WHERE volume_priority = 1 AND policy_name IN (
            SELECT storage_policy FROM system.tables
            WHERE database = {database:String} AND has({tables:Array(String)}, name))
        ) AS volumes
        INNER JOIN (
          SELECT ${REPLICA} AS replica, name AS disk, toFloat64(unreserved_space) AS space,
            toFloat64(total_space) AS size
          FROM ${everywhere("system.disks")}
        ) AS disks ON volumes.replica = disks.replica AND volumes.disk = disks.disk
        GROUP BY volumes.replica, volumes.policy
      ) GROUP BY replica ORDER BY replica`,
    params: { database, tables: [...tables] },
  });
  if (rows.length > 0) return rows;
  throw new CopyDoesNotFitError("the target does not say how much disk space it has");
}
