/**
 * Ends a copy whose caller may not write any more: another run may change the same tables.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";

import { literal, quoted } from "./organization-copy.sql.ts";

const KILLED_WITHIN_MS = 60_000;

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
