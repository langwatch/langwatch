import { memoryRedisDouble } from "@langwatch/test-harness/client-doubles/redis";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { logger } = vi.hoisted(() => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@langwatch/observability", () => ({
  createLogger: () => logger,
}));

import { GatewayAgentCacheEntryUnreadableError } from "../../repositories/gateway-agent-cache.repository.ts";
import { MemoryGatewayAgentCacheEntryRepository } from "../../repositories/memory/memory.gateway-agent-cache.repository.ts";
import { RedisGatewayAgentCacheEntryRepository } from "../../repositories/redis/redis.gateway-agent-cache.repository.ts";
import { GatewayAgentCacheService } from "../gateway-agent-cache.service.ts";

/** A store holding an entry it can no longer open, as Redis does once the key changed. */
function unreadableStore() {
  const store = MemoryGatewayAgentCacheEntryRepository.create();
  return {
    find: () =>
      Promise.reject(
        new GatewayAgentCacheEntryUnreadableError({ cause: new Error("bad ciphertext") }),
      ),
    set: (key: string, value: string, ttlMs: number) => store.set(key, value, ttlMs),
    claim: (key: string, value: string, ttlMs: number) => store.claim(key, value, ttlMs),
    delete: (key: string) => store.delete(key),
  };
}

describe("given the agent cache", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("when entries are written and claimed", () => {
    /** @scenario "A stored entry is read back by its name" */
    /** @scenario "A second write replaces the entry" */
    it("reads the last value written under a name", async () => {
      const service = GatewayAgentCacheService.create({
        store: MemoryGatewayAgentCacheEntryRepository.create(),
      });

      await service.put({ projectId: "project-1", name: "SESSION", value: "first" });
      await service.put({ projectId: "project-1", name: "SESSION", value: "second" });

      await expect(service.get({ projectId: "project-1", name: "SESSION" })).resolves.toEqual({
        name: "SESSION",
        value: "second",
      });
    });

    /** @scenario "A claim on a free name is taken" */
    /** @scenario "A claim on a held name leaves the held value alone" */
    /** @scenario "Only one of several claims sent at once takes the name" */
    it("lets exactly one concurrent claim take a name", async () => {
      const service = GatewayAgentCacheService.create({
        store: MemoryGatewayAgentCacheEntryRepository.create(),
      });

      const claims = await Promise.all(
        ["first", "second", "third"].map((value) =>
          service.claim({ projectId: "project-1", name: "LOCK", value }),
        ),
      );

      expect(claims.filter((claim) => claim.claimed)).toHaveLength(1);
      await expect(service.get({ projectId: "project-1", name: "LOCK" })).resolves.toEqual({
        name: "LOCK",
        value: "first",
      });
    });
  });

  describe("when an entry's lifetime passes", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const passLifetime = () => vi.setSystemTime(Date.now() + 30);
    const shortLived = {
      projectId: "project-1",
      name: "SESSION",
      value: "state",
      ttlSeconds: 0.01,
    };

    /** @scenario An entry stops answering once its lifetime passes */
    it("stops answering the name with the cache miss code", async () => {
      const service = GatewayAgentCacheService.create({
        store: MemoryGatewayAgentCacheEntryRepository.create(),
      });
      await service.put(shortLived);
      await expect(service.get(shortLived)).resolves.toMatchObject({ value: "state" });

      passLifetime();

      await expect(service.get(shortLived)).rejects.toMatchObject({
        code: "cache_entry_not_found",
      });
    });

    /** @scenario A name is free again once its lifetime passes */
    it("lets the next claim take the name", async () => {
      const service = GatewayAgentCacheService.create({
        store: MemoryGatewayAgentCacheEntryRepository.create(),
      });
      await expect(service.claim(shortLived)).resolves.toMatchObject({ claimed: true });
      await expect(service.claim(shortLived)).resolves.toMatchObject({ claimed: false });

      passLifetime();

      await expect(service.claim(shortLived)).resolves.toMatchObject({ claimed: true });
    });
  });

  describe("when the store cannot answer a claim", () => {
    /** @scenario A claim the store cannot answer raises rather than naming a winner */
    it("raises and never reports the name as taken", async () => {
      const store = MemoryGatewayAgentCacheEntryRepository.create();
      const service = GatewayAgentCacheService.create({
        store: {
          find: (key) => store.find(key),
          set: (key, value, ttlMs) => store.set(key, value, ttlMs),
          delete: (key) => store.delete(key),
          claim: () => Promise.reject(new Error("redis unavailable")),
        },
      });

      await expect(
        service.claim({ projectId: "project-1", name: "LOCK", value: "first" }),
      ).rejects.toThrow("redis unavailable");
    });
  });

  describe("when the store can no longer open an entry", () => {
    /** @scenario "An entry the platform can no longer read answers as a miss" */
    it("raises the cache miss code", async () => {
      const service = GatewayAgentCacheService.create({ store: unreadableStore() });

      await expect(service.get({ projectId: "project-1", name: "SESSION" })).rejects.toMatchObject({
        code: "cache_entry_not_found",
      });
    });

    /** @scenario "An entry the platform can no longer read answers as a miss" */
    it("keeps the stored value out of its warning", async () => {
      const redis = memoryRedisDouble();
      await redis.set("ttlcache:agent-cache:project-1:SESSION", "a-secret-nobody-may-log");
      const service = GatewayAgentCacheService.create({
        store: RedisGatewayAgentCacheEntryRepository.create({
          redis,
          cipher: {
            encrypt: (value) => value,
            decrypt: () => {
              throw new Error("bad ciphertext");
            },
          },
        }),
      });

      await expect(service.get({ projectId: "project-1", name: "SESSION" })).rejects.toMatchObject({
        code: "cache_entry_not_found",
      });

      const written = JSON.stringify(logger.warn.mock.calls);
      expect(written).toContain("SESSION");
      expect(written).not.toContain("a-secret-nobody-may-log");
    });
  });

  describe("when the store itself fails a read", () => {
    it("raises the store's error rather than a miss", async () => {
      const service = GatewayAgentCacheService.create({
        store: { ...unreadableStore(), find: () => Promise.reject(new Error("redis unavailable")) },
      });

      await expect(service.get({ projectId: "project-1", name: "SESSION" })).rejects.toThrow(
        "redis unavailable",
      );
    });
  });

  describe("when a project does not hold the name", () => {
    it("raises the cache miss code", async () => {
      const service = GatewayAgentCacheService.create({
        store: MemoryGatewayAgentCacheEntryRepository.create(),
      });

      await expect(service.get({ projectId: "project-1", name: "MISSING" })).rejects.toMatchObject({
        code: "cache_entry_not_found",
      });
    });
  });
});
