/** The viewer cache's memory twin keeps the Redis windows: a viewing, then a payload. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MemoryShareCacheRepository } from "../memory.share-cache.repository.ts";

describe("MemoryShareCacheRepository", () => {
  beforeEach(() => vi.useFakeTimers({ now: 0 }));
  afterEach(() => vi.useRealTimers());

  describe("when a viewer's viewing is recorded", () => {
    it("remembers that viewer alone until the window has passed", async () => {
      const cache = MemoryShareCacheRepository.create();
      const viewing = { shareId: "share-1", viewerKey: "viewer-1" };

      await expect(cache.hasViewing(viewing)).resolves.toBe(false);
      await cache.recordViewing(viewing);
      await expect(cache.hasViewing(viewing)).resolves.toBe(true);
      await expect(cache.hasViewing({ ...viewing, viewerKey: "viewer-2" })).resolves.toBe(false);
      vi.advanceTimersByTime(30 * 60 * 1000);
      await expect(cache.hasViewing(viewing)).resolves.toBe(false);
    });
  });

  describe("when a payload is cached", () => {
    it("answers a copy until it expires", async () => {
      const cache = MemoryShareCacheRepository.create();

      await cache.setPayload("key", { trace: "t-1" });

      await expect(cache.findPayload("key")).resolves.toEqual({ trace: "t-1" });
      vi.advanceTimersByTime(60 * 1000);
      await expect(cache.findPayload("key")).resolves.toBeNull();
    });
  });
});
