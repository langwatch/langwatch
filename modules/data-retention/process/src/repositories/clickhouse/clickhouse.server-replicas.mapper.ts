/** How a statement asks every replica of the routed ClickHouse server, not only the reached one. */
import { z } from "zod";

const clusterRowsSchema = z.array(z.object({ cluster: z.string(), hosts: z.coerce.number() }));
const replicaRowsSchema = z.array(z.object({ replicas: z.coerce.number() }));

/** `cluster` is null on a server of one replica, which answers for itself. */
export type ServerReplicas = Readonly<{ cluster: string | null; count: number }>;

type SystemRead = (input: { table: string; sql: string }) => Promise<unknown[]>;

/** `currentDatabase()` read on another replica names that session's own database. */
export const THIS_DATABASE = "(SELECT currentDatabase())";

/** The widest cluster this server is in, which must reach every replica of its tables. */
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
  if (!widest || widest.hosts < replicas) {
    throw new Error(`No cluster reaches all ${replicas} replicas of this server`);
  }
  return { cluster: widest.cluster, count: replicas };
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
