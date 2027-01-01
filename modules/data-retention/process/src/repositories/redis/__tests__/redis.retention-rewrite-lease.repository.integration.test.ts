/**
 * @vitest-environment node
 * The right to start a stored-retention change, over the Redis LANGWATCH_TEST_REDIS_URL names and
 * its twin in memory.
 * @see modules/data-retention/specs/retention-rewrite-pace.feature
 */
import IORedis, { type Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MemoryRetentionRewriteLeaseRepository } from "../../memory/memory.retention-rewrite-lease.repository.ts";
import type { RetentionRewriteLeaseRepository } from "../../retention-rewrite-lease.repository.ts";
import { RedisRetentionRewriteLeaseRepository } from "../redis.retention-rewrite-lease.repository.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
const prefix = `test/retention-lease/${crypto.randomUUID().slice(0, 8)}`;
let redis: Redis;

const stores: [string, () => RetentionRewriteLeaseRepository][] = [
  [
    "Redis",
    () =>
      RedisRetentionRewriteLeaseRepository.create({
        redis,
        key: `${prefix}/${crypto.randomUUID()}`,
      }),
  ],
  ["memory", () => MemoryRetentionRewriteLeaseRepository.create()],
];

describe.skipIf(!redisUrl).each(stores)("the rewrite lease in %s", (_name, create) => {
  beforeAll(() => {
    redis = new IORedis(redisUrl ?? "", { maxRetriesPerRequest: 0 });
  });

  afterAll(async () => {
    const keys = await redis.keys(`${prefix}/*`);
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  });

  /** @scenario "One holder at a time may start a change" */
  it("refuses a second holder until the first gives it back", async () => {
    const lease = create();

    expect(await lease.acquire({ holder: "first", ttlMs: 60_000 })).toBe(true);
    expect(await lease.acquire({ holder: "second", ttlMs: 60_000 })).toBe(false);
    await lease.release({ holder: "second" });
    expect(await lease.acquire({ holder: "second", ttlMs: 60_000 })).toBe(false);

    await lease.release({ holder: "first" });
    expect(await lease.acquire({ holder: "second", ttlMs: 60_000 })).toBe(true);
  });

  /** @scenario "One holder at a time may start a change" */
  it("passes on when its time runs out, and the late holder cannot give back another's", async () => {
    const lease = create();
    expect(await lease.acquire({ holder: "first", ttlMs: 50 })).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(await lease.acquire({ holder: "second", ttlMs: 60_000 })).toBe(true);
    await lease.release({ holder: "first" });
    expect(await lease.acquire({ holder: "third", ttlMs: 60_000 })).toBe(false);
  });
});
