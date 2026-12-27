/**
 * Ends a copy whose caller may not write any more: another run may change the same tables.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";

import { copyQueryPrefix } from "./organization-copy.base.ts";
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
 * land beside those of the copy that begins now. `database` is the target's. An id that names no
 * organization may be of this one.
 */
export async function endStoppedInserts({
  source,
  target,
  database,
  organizationId,
}: {
  source: CopyServer;
  target: CopyServer;
  database: string;
  organizationId: string;
}): Promise<void> {
  const servers = [source, target];
  const found = await Promise.all(
    servers.map(({ client, cluster }) =>
      rowsOf<{ id: string; isFirst: number }>({
        client,
        query: `SELECT initial_query_id AS id, max(query_id = initial_query_id) AS isFirst
          FROM ${everyReplicaOf({ cluster, table: "system.processes" })}
          WHERE query_kind = 'Insert' AND position(query, {database:String}) > 0
            AND startsWith(initial_query_id, 'langwatch-copy-')
            AND (startsWith(initial_query_id, {own:String})
              OR NOT startsWith(initial_query_id, 'langwatch-copy-of-'))
          GROUP BY id`,
        params: { database, own: copyQueryPrefix({ organizationId }) },
      }),
    ),
  );
  for (const [index, server] of servers.entries()) {
    for (const { id: queryId, isFirst } of found[index] ?? []) {
      // The server that was sent it ends it. Whether it did is asked below, whatever that says.
      if (isFirst === 1) await killStatement({ ...server, queryId }).catch(() => undefined);
    }
  }
  for (const queryId of new Set(found.flat().map(({ id }) => id))) {
    for (const server of servers) await untilStatementEnded({ ...server, queryId });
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
