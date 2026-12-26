/**
 * What each replica of a server answers for itself, and the wait until all of them have the rows
 * written so far.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import type { ClickHouseClient, ClickHouseSettings } from "@clickhouse/client";

import { literal } from "./organization-copy.sql.ts";

const POLL_MS = 200;
/** A question about the replicas takes well under 1 s; one that is away never answers. */
const REPLICAS_ANSWER_WITHIN_MS = 60_000;
/** Before the first entry of a log, which has the number 0. */
const NOTHING_WRITTEN = -1;
/** What `SYSTEM SYNC REPLICA ... LIGHTWEIGHT` waits for: rows on their way, never a merge. */
const FETCHES = ["GET_PART", "ATTACH_PART", "DROP_RANGE", "REPLACE_RANGE", "DROP_PART"];

/** A database and the replicas that must have its rows. */
export interface ReplicatedDatabase {
  readonly client: Pick<ClickHouseClient, "query">;
  readonly database: string;
  readonly cluster: string | undefined;
  readonly replicas: number;
}

export async function rowsOf<Row>({
  client,
  query,
  params,
  settings = {},
}: {
  client: Pick<ClickHouseClient, "query">;
  query: string;
  params: Record<string, unknown>;
  settings?: ClickHouseSettings;
}): Promise<Row[]> {
  const result = await client.query({
    query,
    query_params: params,
    clickhouse_settings: { skip_unavailable_shards: 0, ...settings },
    format: "JSONEachRow",
  });
  return result.json<Row>();
}

/** Rows of a system table of every replica; one that is away holds them up only so long. */
export async function rowsOfReplicas<Row>({
  withinMs = REPLICAS_ANSWER_WITHIN_MS,
  ...asked
}: {
  client: Pick<ClickHouseClient, "query">;
  query: string;
  params: Record<string, unknown>;
  withinMs?: number;
}): Promise<Row[]> {
  return endsWithin({ what: "each replica's answer", withinMs, work: () => rowsOf<Row>(asked) });
}

/** Waits for work no longer than this. A statement given up on may still run on its server. */
export async function endsWithin<Result>({
  what,
  withinMs,
  work,
}: {
  what: string;
  withinMs: number;
  work: () => Promise<Result>;
}): Promise<Result> {
  let timer: NodeJS.Timeout | undefined;
  const over = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`waited ${Math.round(withinMs / 1_000)} s for ${what}`)),
      withinMs,
    );
  });
  try {
    return await Promise.race([work(), over]);
  } finally {
    clearTimeout(timer);
  }
}

export function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Runs a read a move needs later, and names it where the server refuses it. */
export async function assertCanRead({
  what,
  read,
}: {
  what: string;
  read: () => Promise<unknown>;
}): Promise<void> {
  try {
    await read();
  } catch (error) {
    throw new Error(`A move reads ${what} and cannot: ${messageOf(error)}`, { cause: error });
  }
}

/** What a statement reads to see each replica's own answer; one that is away fails it. */
export function everyReplicaOf({
  cluster,
  table,
}: {
  cluster: string | undefined;
  table: string;
}): string {
  return cluster === undefined
    ? table
    : `clusterAllReplicas(${literal({ value: cluster })}, ${table})`;
}

/**
 * Waits until every replica fetched what `tables` hold now. One question asks for all of them:
 * `SYSTEM SYNC REPLICA ... ON CLUSTER` goes through the cluster's own queue once for each table,
 * which took 20 s for 70 of them on a busy server.
 */
export async function untilEveryReplicaHas({
  server,
  tables,
  withinMs,
}: {
  server: ReplicatedDatabase;
  tables: readonly string[];
  withinMs: number;
}): Promise<void> {
  if (server.replicas < 2 || tables.length === 0) return;
  const deadline = performance.now() + withinMs;
  const waitOr = async (left: readonly string[]) => {
    if (performance.now() > deadline) {
      const names = [...new Set(left)].slice(0, 5).join(", ");
      throw new Error(`Not every replica of ${server.database} has the rows of ${names}`);
    }
    await pause(POLL_MS);
  };
  const last = await lastEntriesOf({ server, tables });
  for (;;) {
    const log = new Map((await logOf({ server, tables })).map((row) => [row.table, row]));
    const behind = tables.filter((table) => {
      const { read = 0, answered = 0 } = log.get(table) ?? {};
      return answered < server.replicas || read <= (last.get(table) ?? NOTHING_WRITTEN);
    });
    if (behind.length === 0) break;
    await waitOr(behind);
  }
  let open = await fetchesOf({ server, tables });
  while (open.size > 0) {
    await waitOr([...open.values()]);
    const now = await fetchesOf({ server, tables });
    open = new Map([...open].filter(([id]) => now.has(id)));
  }
}

/**
 * Waits until every replica takes part in a table just created. Until then an insert that needs
 * two of them is refused (Code 285), or waits for a replica that never counts itself in.
 */
export async function untilEveryReplicaServes({
  server: { client, database, cluster, replicas },
  table,
  withinMs,
}: {
  server: ReplicatedDatabase;
  table: string;
  withinMs: number;
}): Promise<void> {
  if (replicas < 2) return;
  const deadline = performance.now() + withinMs;
  for (;;) {
    const [row] = await rowsOf<{ serving: number }>({
      client,
      query: `SELECT toUInt32(countIf(NOT is_readonly AND active_replicas >= {replicas:UInt32})) AS serving
        FROM ${everyReplicaOf({ cluster, table: "system.replicas" })}
        WHERE database = {database:String} AND table = {table:String}`,
      params: { database, table, replicas },
    });
    if ((row?.serving ?? 0) >= replicas) return;
    if (performance.now() > deadline) {
      throw new Error(`${row?.serving ?? 0} of ${replicas} replicas serve the new table ${table}`);
    }
    await pause(POLL_MS);
  }
}

/**
 * Asks both questions of the wait once. A user who may not see a table gets no row for it instead
 * of an error, and the wait would run to its end.
 */
export async function assertReplicasAnswer({ server, tables }: TablesOfServer): Promise<void> {
  const answered = new Map(
    (await logOf({ server, tables })).map((row) => [row.table, row.answered]),
  );
  await fetchesOf({ server, tables });
  if (server.replicas < 2) return;
  const silent = tables.filter((table) => (answered.get(table) ?? 0) < server.replicas);
  if (silent.length === 0) return;
  const names = silent.slice(0, 5).join(", ");
  throw new Error(`not each of ${server.replicas} replicas answers for ${names}`);
}

interface TablesOfServer {
  server: ReplicatedDatabase;
  tables: readonly string[];
}

/**
 * The number of each table's last entry. A log with one entry and an empty one both say 0, so
 * which of the two it is comes from whether any replica holds a part.
 */
async function lastEntriesOf({ server, tables }: TablesOfServer): Promise<Map<string, number>> {
  const { client, database, cluster } = server;
  const last = new Map((await logOf({ server, tables })).map((row) => [row.table, row.written]));
  const unsure = [...last].flatMap(([table, entry]) => (entry === 0 ? [table] : []));
  if (unsure.length === 0) return last;
  const held = await rowsOfReplicas<{ table: string }>({
    client,
    query: `SELECT DISTINCT table FROM ${everyReplicaOf({ cluster, table: "system.parts" })}
      WHERE database = {database:String} AND has({tables:Array(String)}, table)`,
    params: { database, tables: unsure },
  });
  const holding = new Set(held.map(({ table }) => table));
  for (const table of unsure) if (!holding.has(table)) last.set(table, NOTHING_WRITTEN);
  return last;
}

/** Each table's last entry in the log its replicas share, and how far the slowest one read it. */
function logOf({ server: { client, database, cluster }, tables }: TablesOfServer) {
  return rowsOfReplicas<{ table: string; written: number; read: number; answered: number }>({
    client,
    query: `SELECT table, toFloat64(max(log_max_index)) AS written,
        toFloat64(min(log_pointer)) AS read,
        toUInt32(countIf(zookeeper_exception = '')) AS answered
      FROM ${everyReplicaOf({ cluster, table: "system.replicas" })}
      WHERE database = {database:String} AND has({tables:Array(String)}, table) GROUP BY table`,
    params: { database, tables: [...tables] },
  });
}

/** The parts each replica knows of and has not fetched yet, with the table of each. */
async function fetchesOf({
  server: { client, database, cluster },
  tables,
}: TablesOfServer): Promise<Map<string, string>> {
  const rows = await rowsOfReplicas<{ id: string; table: string }>({
    client,
    query: `SELECT concat(hostName(), ' ', toString(serverUUID()), ' ', table, ' ', node_name) AS id,
        table
      FROM ${everyReplicaOf({ cluster, table: "system.replication_queue" })}
      WHERE database = {database:String} AND has({tables:Array(String)}, table)
        AND has({fetches:Array(String)}, toString(type))`,
    params: { database, tables: [...tables], fetches: FETCHES },
  });
  return new Map(rows.map(({ id, table }) => [id, table]));
}
