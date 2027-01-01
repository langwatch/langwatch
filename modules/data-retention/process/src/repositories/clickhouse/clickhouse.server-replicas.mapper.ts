/** How a statement asks every replica of the routed ClickHouse server, not only the reached one. */
import { z } from "zod";

const clusterRowsSchema = z.array(z.object({ cluster: z.string(), hosts: z.coerce.number() }));
const replicaRowsSchema = z.array(z.object({ replicas: z.coerce.number() }));
const uncoveredRowsSchema = z.array(z.object({ uncovered: z.coerce.number() }));
/** ClickHouse's ACCESS_DENIED: this user has no grant to read over a cluster. */
const accessDeniedSchema = z.object({ code: z.literal("497") });

/** `cluster` is null on a server of one replica, which answers for itself. */
export type ServerReplicas = Readonly<{ cluster: string | null; count: number }>;

type SystemRead = (input: { table: string; sql: string }) => Promise<unknown[]>;

/** `currentDatabase()` read on another replica names that session's own database. */
export const THIS_DATABASE = "(SELECT currentDatabase())";

/** This installation has no cluster that reads every replica. One that is away is not this. */
export class NoClusterOfReplicasError extends Error {
  constructor({ replicas }: { replicas: number }) {
    super(`No cluster reaches all ${replicas} replicas of this server`);
    this.name = "NoClusterOfReplicasError";
  }
}

/** The widest cluster this server is in, which must reach every replica of each of its tables. */
export async function findServerReplicas({ read }: { read: SystemRead }): Promise<ServerReplicas> {
  const [held] = replicaRowsSchema.parse(
    await read({
      table: "system.replicas",
      sql: `
        SELECT toUInt32(greatest(max(total_replicas), 1)) AS replicas
        FROM system.replicas WHERE database = currentDatabase()
      `,
    }),
  );
  const replicas = held?.replicas ?? 1;
  if (replicas === 1) return { cluster: null, count: 1 };
  const [widest] = clusterRowsSchema.parse(
    await read({
      table: "system.clusters",
      sql: `
        SELECT cluster, toUInt32(uniqExact(host_name, port)) AS hosts
        FROM system.clusters GROUP BY cluster HAVING max(is_local) = 1
        ORDER BY hosts DESC, cluster LIMIT 1
      `,
    }),
  );
  if (!widest || widest.hosts < replicas) throw new NoClusterOfReplicasError({ replicas });
  if (!(await coversEveryTable({ cluster: widest.cluster, read }))) {
    throw new NoClusterOfReplicasError({ replicas });
  }
  return { cluster: widest.cluster, count: replicas };
}

/** Enough hosts can still be other servers: each table's replicas are looked for by name. */
async function coversEveryTable({
  cluster,
  read,
}: {
  cluster: string;
  read: SystemRead;
}): Promise<boolean> {
  try {
    const [found] = uncoveredRowsSchema.parse(
      await read({
        table: "system.replicas",
        sql: `
          SELECT toUInt32(countIf(reached < registered)) AS uncovered
          FROM (
            SELECT uniqExact(replica_name) AS reached, max(total_replicas) AS registered
            FROM clusterAllReplicas(${quoted(cluster)}, system.replicas)
            WHERE database = ${THIS_DATABASE}
            GROUP BY table, zookeeper_path
          )
        `,
      }),
    );
    return found?.uncovered === 0;
  } catch (error) {
    if (accessDeniedSchema.validate(error)) return false;
    throw error;
  }
}

/** A read of each replica's own answer; one that is away fails it. */
export function everyReplicaOf({
  replicas,
  table,
}: {
  replicas: ServerReplicas;
  table: string;
}): string {
  if (replicas.cluster === null) return table;
  return `clusterAllReplicas(${quoted(replicas.cluster)}, ${table})`;
}

export const quoted = (name: string): string =>
  `'${name.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
