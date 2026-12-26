/**
 * Ends a copy whose caller may not write any more: another run may change the same tables.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";

import { everyReplicaOf, pause, rowsOf } from "./organization-copy.replicas.ts";
import { literal, quoted } from "./organization-copy.sql.ts";

const KILLED_WITHIN_MS = 60_000;
const ENDED_WITHIN_MS = 5 * 60_000;
const POLL_MS = 500;

/** Whether a statement failed as it, or its server, reached a limit of memory. */
export function isOutOfMemory(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    ("code" in error && error.code === "241") || /memory limit .*exceeded/i.test(error.message)
  );
}

interface CopyServer {
  readonly client: Pick<ClickHouseClient, "query" | "command">;
  readonly cluster: string | undefined;
}

/**
 * Ends the inserts of a copy whose driver died: a server runs one to its end, and its rows would
 * land beside those of the copy that begins now. `database` is the target's.
 */
export async function endStoppedInserts({
  source,
  target,
  database,
}: {
  source: CopyServer;
  target: CopyServer;
  database: string;
}): Promise<void> {
  const running = async ({ client, cluster }: CopyServer) =>
    rowsOf<{ id: string }>({
      client,
      query: `SELECT DISTINCT initial_query_id AS id
        FROM ${everyReplicaOf({ cluster, table: "system.processes" })}
        WHERE startsWith(initial_query_id, 'langwatch-copy-') AND query_kind = 'Insert'
          AND position(query, {database:String}) > 0`,
      params: { database },
    });
  const found = (await Promise.all([source, target].map(running))).flat().map(({ id }) => id);
  for (const queryId of new Set(found)) {
    // Whether it ended is asked below, whatever the server says to this.
    await killStatement({ ...source, queryId }).catch(() => undefined);
    await untilStatementEnded({ ...source, queryId });
    await untilStatementEnded({ ...target, queryId });
  }
}

/**
 * Waits until no replica runs a part of a statement that failed: the server that takes a pushed
 * insert may still store a block after the one that sends it has answered.
 */
export async function untilStatementEnded({
  client,
  cluster,
  queryId,
}: {
  client: Pick<ClickHouseClient, "query">;
  cluster: string | undefined;
  queryId: string;
}): Promise<void> {
  const deadline = performance.now() + ENDED_WITHIN_MS;
  for (;;) {
    const running = await rowsOf<{ id: string }>({
      client,
      query: `SELECT query_id AS id FROM ${everyReplicaOf({ cluster, table: "system.processes" })}
        WHERE initial_query_id = {id:String} AND query_id != queryID()`,
      params: { id: queryId },
    });
    if (running.length === 0) return;
    if (performance.now() > deadline) {
      throw new Error(`the target still runs the insert ${queryId}, which failed`);
    }
    await pause(POLL_MS);
  }
}

/** Settles as `work` does, or fails as soon as the signal is aborted, and leaves `work` behind. */
export function unlessAborted<Result>({
  signal,
  work,
}: {
  signal: AbortSignal | undefined;
  work: Promise<Result>;
}): Promise<Result> {
  if (signal === undefined) return work;
  const stop = new AbortController();
  const aborted = new Promise<never>((_resolve, reject) => {
    const fail = () => reject(signal.reason);
    if (signal.aborted) fail();
    else signal.addEventListener("abort", fail, { once: true, signal: stop.signal });
  });
  return Promise.race([work, aborted]).finally(() => stop.abort());
}

/**
 * Ends a statement on whichever replica runs it, and waits: a server runs an insert to its end
 * after its caller hung up. What it already wrote stays, and the next full copy deletes it.
 */
export async function killStatement({
  client,
  cluster,
  queryId,
}: {
  client: Pick<ClickHouseClient, "command">;
  cluster: string | undefined;
  queryId: string;
}): Promise<void> {
  const everywhere = cluster === undefined ? "" : ` ON CLUSTER ${quoted({ identifier: cluster })}`;
  await client
    .command({
      query: `KILL QUERY${everywhere} WHERE query_id = ${literal({ value: queryId })} SYNC`,
      abort_signal: AbortSignal.timeout(KILLED_WITHIN_MS),
    })
    .catch((error: unknown) => {
      throw new Error(`the statement ${queryId} may still run, and was not ended`, {
        cause: error,
      });
    });
}
