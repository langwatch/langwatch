import { memoryRedisDouble } from "@langwatch/test-harness/client-doubles/redis";
import { describe, expect, it } from "vitest";

import { RedisShareCacheRepository } from "../redis.share-cache.repository.ts";

describe("RedisShareCacheRepository", () => {
  describe("when it caches an assembled shared trace", () => {
    it("writes the payload with its one-minute expiry in the same command", async () => {
      const redis = memoryRedisDouble();
      const cache = RedisShareCacheRepository.create({ redis });

      await cache.setPayload("share-1", { trace: "t-1" });

      expect(await redis.ttl("shared_trace:share-1")).toBe(60);
    });
  });

  describe("when it records a viewing", () => {
    it("writes the viewer's key with its window in the same command", async () => {
      const redis = memoryRedisDouble();
      const cache = RedisShareCacheRepository.create({ redis });

      await cache.recordViewing({ shareId: "share-1", viewerKey: "viewer-1" });

      expect(await redis.ttl("share_view:share-1:viewer-1")).toBe(1800);
      expect(await cache.hasViewing({ shareId: "share-1", viewerKey: "viewer-1" })).toBe(true);
    });
  });

  describe("when it is asked about a viewer it has not recorded", () => {
    it("answers no, and asking records nothing", async () => {
      const redis = memoryRedisDouble();
      const cache = RedisShareCacheRepository.create({ redis });
      const viewing = { shareId: "share-1", viewerKey: "viewer-1" };

      expect(await cache.hasViewing(viewing)).toBe(false);
      expect(await cache.hasViewing(viewing)).toBe(false);
    });
  });

  describe("when Redis fails", () => {
    it("reads as not recorded, and recording does not throw", async () => {
      const down = async () => {
        throw new Error("down");
      };
      const redis = memoryRedisDouble({ script: { get: down, set: down } });
      const cache = RedisShareCacheRepository.create({ redis });
      const viewing = { shareId: "share-1", viewerKey: "viewer-1" };

      await expect(cache.recordViewing(viewing)).resolves.toBeUndefined();
      await expect(cache.hasViewing(viewing)).resolves.toBe(false);
    });
  });

  describe("when a removed trace's links are held", () => {
    it("holds each link for two payload lifetimes and leaves other links alone", async () => {
      const redis = memoryRedisDouble();
      const cache = RedisShareCacheRepository.create({ redis });

      await cache.holdPayloads(["token-1"]);

      expect(await redis.ttl("shared_trace_hold:token-1")).toBe(120);
      expect(await cache.isPayloadHeld("token-1")).toBe(true);
      expect(await cache.isPayloadHeld("token-2")).toBe(false);
    });
  });
});
