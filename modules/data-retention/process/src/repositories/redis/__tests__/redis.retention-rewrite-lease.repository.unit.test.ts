/**
 * @vitest-environment node
 * The lease over a Redis client that keeps its calls waiting, as the shared one does while it
 * reconnects.
 * @see modules/data-retention/specs/retention-rewrite-pace.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import {
  RedisRetentionRewriteLeaseRepository,
  type RetentionRewriteLeaseRedis,
} from "../redis.retention-rewrite-lease.repository.ts";

/** Each call waits until `reconnect`, then answers. */
function reconnectingRedis() {
  let reconnect = (): void => {};
  const connected = new Promise<void>((resolve) => {
    reconnect = resolve;
  });
  const given = vi.fn();
  const redis = createApiFixture<RetentionRewriteLeaseRedis>({
    set: (): Promise<"OK"> => connected.then(() => "OK" as const),
    eval: (...args: unknown[]) => connected.then(() => given(args.at(-1))),
  });
  return {
    given,
    reconnect: () => reconnect(),
    lease: RedisRetentionRewriteLeaseRepository.create({ redis, answerMs: 20 }),
  };
}

describe("given Redis keeps the calls of the lease waiting", () => {
  /** @scenario "Redis that does not answer holds no change up" */
  it("fails the ask, and gives back a lease that arrives late", async () => {
    const { given, lease, reconnect } = reconnectingRedis();

    await expect(lease.acquire({ holder: "first", ttlMs: 60_000 })).rejects.toBeInstanceOf(Error);
    expect(given).not.toHaveBeenCalled();

    reconnect();
    await vi.waitFor(() => expect(given).toHaveBeenCalledWith("first"));
  });

  /** @scenario "Redis that does not answer holds no change up" */
  it("fails the give-back", async () => {
    const { lease } = reconnectingRedis();

    await expect(lease.release({ holder: "first" })).rejects.toBeInstanceOf(Error);
  });
});
