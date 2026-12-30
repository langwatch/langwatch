/**
 * How a statement that PostgreSQL's connection limit refused is sent again (analytics ADR-008).
 * @see specs/lwql/isolation.feature
 */
import { nowInstant } from "@langwatch/time";

/**
 * How long a statement refused by PostgreSQL's connection limit is sent again: pauses that double
 * from the first to the longest, each cut by up to half so refused statements do not return as one.
 */
export const LWQL_CONNECTION_LIMIT_RETRY = {
  attempts: 8,
  totalMs: 6_000,
  firstPauseMs: 200,
  longestPauseMs: 1_200,
} as const;

function pauseBefore({ attempt }: { attempt: number }): number {
  const { firstPauseMs, longestPauseMs } = LWQL_CONNECTION_LIMIT_RETRY;
  const pause = Math.min(longestPauseMs, firstPauseMs * 2 ** (attempt - 1));
  return Math.round(pause * (0.5 + Math.random() / 2));
}

/**
 * Sends the statement, and again while PostgreSQL's connection limit alone refuses it. No other
 * failure is retried: a pool that gave no connection has already waited (analytics ADR-008).
 */
export async function sentWithinConnectionLimit<T>({
  send,
  isLimit,
  sleep,
}: {
  send: () => Promise<T>;
  /** Whether a failure is that limit's refusal. */
  isLimit: (error: unknown) => boolean;
  sleep: (ms: number) => Promise<void>;
}): Promise<T> {
  const { attempts, totalMs } = LWQL_CONNECTION_LIMIT_RETRY;
  const startedAt = nowInstant().epochMilliseconds;
  const hasTimeFor = (ms: number) => nowInstant().epochMilliseconds - startedAt + ms <= totalMs;
  for (let attempt = 1; attempt < attempts; attempt++) {
    try {
      return await send();
    } catch (error) {
      if (!isLimit(error)) throw error;
      const pause = pauseBefore({ attempt });
      if (!hasTimeFor(pause)) throw error;
      await sleep(pause);
      if (!hasTimeFor(0)) throw error;
    }
  }
  return send();
}
