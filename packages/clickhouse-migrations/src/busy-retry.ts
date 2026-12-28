import { setTimeout as sleep } from "node:timers/promises";

import type { ClickHouseClient } from "@clickhouse/client";
import { createLogger } from "@langwatch/observability";

import { isServerBusyError } from "./goose.migration-runner.ts";

const logger = createLogger("langwatch:clickhouse:busy-retry");

/** How long a statement is sent again while ClickHouse has every query slot taken (Code 202). */
export const BUSY_WAIT_MS = 60_000;
const BUSY_FIRST_DELAY_MS = 500;
const BUSY_MAX_DELAY_MS = 5_000;

/** How long one statement waits for a busy server, and what ends that wait early. */
export interface BusyWait {
  readonly busyWaitMs?: number;
  readonly signal?: AbortSignal;
  /** Injectable for tests; the default ends early once `signal` aborts. */
  readonly wait?: (ms: number, signal: AbortSignal | undefined) => Promise<unknown>;
  readonly now?: () => number;
}

/**
 * Runs `run` again after a growing pause while ClickHouse refuses it as busy. The server refuses
 * before it runs anything, so a write is safe to send again (upgrade-command.feature).
 */
export async function retryWhileBusy<T>({
  run,
  busyWaitMs = BUSY_WAIT_MS,
  signal,
  wait = (ms, aborted) => sleep(ms, undefined, { signal: aborted }),
  now = () => performance.now(),
}: BusyWait & { run: () => Promise<T> }): Promise<T> {
  const deadline = now() + busyWaitMs;
  for (let delayMs = BUSY_FIRST_DELAY_MS; ; delayMs *= 2) {
    try {
      return await run();
    } catch (error) {
      const leftMs = deadline - now();
      if (!isServerBusyError(error) || leftMs <= 0) throw error;
      const waitMs = Math.min(delayMs, BUSY_MAX_DELAY_MS, leftMs);
      logger.warn(
        { waitMs, leftMs: Math.round(leftMs) },
        "ClickHouse is too busy to take a statement; asking again",
      );
      await wait(waitMs, signal);
    }
  }
}

/** The calls that send one statement; an insert's rows must be an array, which can be resent. */
const STATEMENT_CALLS: ReadonlySet<PropertyKey> = new Set(["command", "exec", "insert", "query"]);

/** The same client, with every statement it sends run through `retryWhileBusy`. */
export function busyRetryingClient({
  client,
  ...busy
}: BusyWait & { client: ClickHouseClient }): ClickHouseClient {
  return new Proxy(client, {
    get(target, key) {
      const member: unknown = Reflect.get(target, key, target);
      if (typeof member !== "function") return member;
      if (!STATEMENT_CALLS.has(key)) return member.bind(target);
      return (...input: unknown[]) =>
        retryWhileBusy({ ...busy, run: async () => member.apply(target, input) });
    },
  });
}
