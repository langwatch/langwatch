import { memoryRedisDouble, memoryRedisStore } from "@langwatch/test-harness/client-doubles/redis";
import { describe, expect, it, vi } from "vitest";

import type { AutomationContainmentClaimRepository } from "../automation-containment-claim.repository.ts";
import { MemoryAutomationContainmentClaimRepository } from "../memory/memory.automation-containment-claim.repository.ts";
import { RedisAutomationContainmentClaimRepository } from "../redis/redis.automation-containment-claim.repository.ts";

const backends: [string, () => AutomationContainmentClaimRepository][] = [
  ["memory", () => MemoryAutomationContainmentClaimRepository.create()],
  [
    "redis",
    () =>
      RedisAutomationContainmentClaimRepository.create({
        connection: memoryRedisDouble({ store: memoryRedisStore() }),
      }),
  ],
];

describe.each(backends)("given the %s containment claims", (name, open) => {
  const key = `first:${name}`;

  it("keeps the first time until it is forgotten", async () => {
    const claims = open();
    expect(await claims.keepFirstTime({ key, at: 1_000, ttlSeconds: 60 })).toBe(1_000);
    expect(await claims.keepFirstTime({ key, at: 61_000, ttlSeconds: 60 })).toBe(1_000);

    await claims.forgetFirstTime(key);

    expect(await claims.keepFirstTime({ key, at: 121_000, ttlSeconds: 60 })).toBe(121_000);
  });
});

describe("given Redis is unreachable", () => {
  it("keeps the first time in this process instead", async () => {
    const away = async () => {
      throw new Error("the connection closed");
    };
    const logger = { warn: vi.fn() };
    const claims = RedisAutomationContainmentClaimRepository.create({
      connection: { set: away, get: away, del: away, eval: away } as never,
      logger,
    });
    const key = "first:unreachable";

    expect(await claims.keepFirstTime({ key, at: 1_000, ttlSeconds: 60 })).toBe(1_000);
    expect(await claims.keepFirstTime({ key, at: 61_000, ttlSeconds: 60 })).toBe(1_000);
    await claims.forgetFirstTime(key);
    expect(await claims.keepFirstTime({ key, at: 90_000, ttlSeconds: 60 })).toBe(90_000);
    expect(logger.warn).toHaveBeenCalled();
  });
});
