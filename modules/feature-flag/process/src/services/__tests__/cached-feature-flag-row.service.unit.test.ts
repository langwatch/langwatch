import { describe, expect, it, vi } from "vitest";

import { type FeatureFlagCache, type FeatureFlagCacheSlot } from "../../app/feature-flag.app.ts";
import { MemoryFeatureFlagRepository } from "../../repositories/memory/memory.feature-flag.repository.ts";
import { CachedFeatureFlagRowService } from "../cached-feature-flag-row.service.ts";

class RecordingCache implements FeatureFlagCache {
  readonly values = new Map<string, FeatureFlagCacheSlot>();
  readonly deleted: string[] = [];

  async findSlot(key: string): Promise<FeatureFlagCacheSlot | undefined> {
    return this.values.get(key);
  }

  async set(key: string, slot: FeatureFlagCacheSlot): Promise<void> {
    this.values.set(key, slot);
  }

  async delete(key: string): Promise<void> {
    this.deleted.push(key);
    this.values.delete(key);
  }
}

function createHarness() {
  let now = 0;
  const repository = MemoryFeatureFlagRepository.create(() => now);
  const cache = new RecordingCache();
  const store = CachedFeatureFlagRowService.create({ repository, cache, now: () => now });

  return {
    cache,
    repository,
    store,
    advanceBy: (durationMs: number) => {
      now += durationMs;
    },
  };
}

async function writeRow(
  repository: MemoryFeatureFlagRepository,
  key: string,
  enabled: boolean,
): Promise<void> {
  await repository.upsertEnabled({ key, enabled, lastEditedBy: "operator" });
}

describe("CachedFeatureFlagRowService", () => {
  it("holds a repository row locally for five seconds, then reads it again", async () => {
    const harness = createHarness();
    await writeRow(harness.repository, "flag", false);
    const find = vi.spyOn(harness.repository, "findByKey");

    await expect(harness.store.findRow("flag")).resolves.toMatchObject({ enabled: false });
    await writeRow(harness.repository, "flag", true);
    harness.cache.values.clear();
    await expect(harness.store.findRow("flag")).resolves.toMatchObject({ enabled: false });

    harness.advanceBy(5_000);
    await expect(harness.store.findRow("flag")).resolves.toMatchObject({ enabled: true });
    expect(find).toHaveBeenCalledTimes(2);
  });

  it("uses a shared-cache hit without reading the repository", async () => {
    const harness = createHarness();
    harness.cache.values.set("flag", { row: { enabled: true, rules: [] } });
    const find = vi.spyOn(harness.repository, "findByKey");

    await expect(harness.store.findRow("flag")).resolves.toMatchObject({ enabled: true });
    expect(find).not.toHaveBeenCalled();
  });

  it("falls back to an absent row when the repository read fails", async () => {
    const harness = createHarness();
    vi.spyOn(harness.repository, "findByKey").mockRejectedValueOnce(new Error("offline"));

    await expect(harness.store.findRow("flag")).resolves.toBeNull();
  });

  describe("given a row was read for the key earlier", () => {
    it("answers with that row when the repository can't be read", async () => {
      const harness = createHarness();
      await writeRow(harness.repository, "flag", false);
      await harness.store.findRow("flag");
      harness.cache.values.clear();
      harness.advanceBy(5_000);
      vi.spyOn(harness.repository, "findByKey").mockRejectedValueOnce(new Error("offline"));

      await expect(harness.store.findRow("flag")).resolves.toMatchObject({ enabled: false });
    });

    it("keeps answering with that row while the repository rests", async () => {
      const harness = createHarness();
      await writeRow(harness.repository, "flag", false);
      await harness.store.findRow("flag");
      harness.cache.values.clear();
      harness.advanceBy(5_000);
      vi.spyOn(harness.repository, "findByKey").mockRejectedValueOnce(new Error("offline"));
      await harness.store.findRow("other");

      await expect(harness.store.findRow("flag")).resolves.toMatchObject({ enabled: false });
    });

    it("answers with no row once the last read found the row gone", async () => {
      const harness = createHarness();
      await writeRow(harness.repository, "flag", false);
      await harness.store.findRow("flag");
      await harness.repository.deleteByKey("flag");
      await harness.store.invalidate("flag");
      await harness.store.findRow("flag");
      harness.cache.values.clear();
      harness.advanceBy(5_000);
      vi.spyOn(harness.repository, "findByKey").mockRejectedValueOnce(new Error("offline"));

      await expect(harness.store.findRow("flag")).resolves.toBeNull();
    });
  });

  it("rests the repository for the local window after a failed read, for every key", async () => {
    const harness = createHarness();
    await writeRow(harness.repository, "other", true);
    const find = vi
      .spyOn(harness.repository, "findByKey")
      .mockRejectedValueOnce(new Error("The table `public.FeatureFlag` does not exist"));

    await expect(harness.store.findRow("flag")).resolves.toBeNull();
    await expect(harness.store.findRow("other")).resolves.toBeNull();
    expect(find).toHaveBeenCalledOnce();

    harness.advanceBy(5_000);
    await expect(harness.store.findRow("other")).resolves.toMatchObject({ enabled: true });
  });

  /** @scenario "An operator write is visible to the next resolution" */
  it("invalidates both cache tiers before the next read", async () => {
    const harness = createHarness();
    await writeRow(harness.repository, "flag", false);
    await harness.store.findRow("flag");
    await writeRow(harness.repository, "flag", true);

    await harness.store.invalidate("flag");

    await expect(harness.store.findRow("flag")).resolves.toMatchObject({ enabled: true });
    expect(harness.cache.deleted).toEqual(["flag"]);
  });

  it("prunes the oldest local row when the process cache exceeds its bound", async () => {
    const harness = createHarness();
    const find = vi.spyOn(harness.repository, "findByKey");

    for (let index = 0; index <= 5_000; index += 1) {
      const key = `flag-${index}`;
      await writeRow(harness.repository, key, true);
      await harness.store.findRow(key);
    }
    harness.cache.values.clear();
    find.mockClear();

    await harness.store.findRow("flag-5000");
    await harness.store.findRow("flag-0");

    expect(find).toHaveBeenCalledOnce();
    expect(find).toHaveBeenCalledWith("flag-0");
  });
});
