/**
 * A read over several ClickHouse servers that no move of organizations falls into.
 * Spec: specs/private-dataplane/clickhouse-placement-moves.feature
 */

/** A move is prepared and held for a minute or two; the copy before that disturbs no read. */
const WAIT_MS = 5 * 60_000;
const LOOK_AGAIN_MS = 1_000;

/**
 * Runs `read` and answers what it read once no organization changed servers meanwhile. A server
 * read before a switch and another one after it would miss the rows of who moved, or keep old
 * ones. Undefined where moves left no time for the read.
 */
export async function readBetweenMoves<Answer>({
  client,
  read,
}: {
  /** A client that follows no move names no mark. */
  client: { moveMark?: () => string | null };
  read: () => Promise<Answer>;
}): Promise<{ answer: Answer } | undefined> {
  const markOf = () => (client.moveMark === undefined ? "" : client.moveMark());
  const deadline = globalThis.performance.now() + WAIT_MS;
  while (globalThis.performance.now() < deadline) {
    const before = markOf();
    if (before === null) {
      await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS));
      continue;
    }
    const answer = await read();
    if (markOf() === before) return { answer };
  }
  return undefined;
}
