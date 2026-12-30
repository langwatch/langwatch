import { describe, expect, it, vi } from "vitest";

import {
  type FeatureFlagCache,
  type FeatureFlagCacheSlot,
  type FeatureFlagRow,
} from "../../app/feature-flag.app.ts";
import { MemoryFeatureFlagRepository } from "../../repositories/memory/memory.feature-flag.repository.ts";
import { CachedFeatureFlagRowService, UNREADABLE_ROW } from "../cached-feature-flag-row.service.ts";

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

type Deferred<T = FeatureFlagRow | null> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
};

function deferred<T = FeatureFlagRow | null>(): Deferred<T> {
  const settle: Pick<Deferred<T>, "resolve" | "reject"> = { resolve: () => {}, reject: () => {} };
  const promise = new Promise<T>((resolve, reject) => {
    Object.assign(settle, { resolve, reject });
  });
  return { promise, ...settle };
}

const OLD_ROW: FeatureFlagRow = { enabled: false, rules: [] };

function createHarness() {
  let now = 0;
  const repository = MemoryFeatureFlagRepository.create(() => now);
  const cache = new RecordingCache();
  const store = CachedFeatureFlagRowService.create({ repository, cache, now: () => now });

  return {
    cache,
    repository,
    store,
    find: (key: string, { isKeptRowAccepted = true } = {}) =>
      store.findRow({ key, isKeptRowAccepted }),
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

    await expect(harness.find("flag")).resolves.toMatchObject({ enabled: false });
    await writeRow(harness.repository, "flag", true);
    harness.cache.values.clear();
    await expect(harness.find("flag")).resolves.toMatchObject({ enabled: false });

    harness.advanceBy(5_000);
    await expect(harness.find("flag")).resolves.toMatchObject({ enabled: true });
    expect(find).toHaveBeenCalledTimes(2);
  });

  it("uses a shared-cache hit without reading the repository", async () => {
    const harness = createHarness();
    harness.cache.values.set("flag", { row: { enabled: true, rules: [] } });
    const find = vi.spyOn(harness.repository, "findByKey");

    await expect(harness.find("flag")).resolves.toMatchObject({ enabled: true });
    expect(find).not.toHaveBeenCalled();
  });

  it("answers unreadable, not an absent row, when the repository read fails", async () => {
    const harness = createHarness();
    vi.spyOn(harness.repository, "findByKey").mockRejectedValueOnce(new Error("offline"));

    await expect(harness.find("flag")).resolves.toBe(UNREADABLE_ROW);
  });

  it("rests only the key whose read failed, for the local window", async () => {
    const harness = createHarness();
    await writeRow(harness.repository, "other", true);
    const find = vi
      .spyOn(harness.repository, "findByKey")
      .mockRejectedValueOnce(new Error("The table `public.FeatureFlag` does not exist"));

    await expect(harness.find("flag")).resolves.toBe(UNREADABLE_ROW);
    await expect(harness.find("flag")).resolves.toBe(UNREADABLE_ROW);
    await expect(harness.find("other")).resolves.toMatchObject({ enabled: true });
    expect(find.mock.calls.map(([key]) => key)).toEqual(["flag", "other"]);

    harness.advanceBy(5_000);
    await expect(harness.find("flag")).resolves.toBeNull();
  });

  /** @scenario "A failed read answers the row this process last read, for five minutes" */
  it("answers the last read row, an absent one too, while its read fails or rests", async () => {
    const harness = createHarness();
    await writeRow(harness.repository, "flag", false);
    await harness.find("flag");
    await harness.find("absent");
    harness.cache.values.clear();
    harness.advanceBy(5_000);
    const find = vi.spyOn(harness.repository, "findByKey").mockRejectedValue(new Error("offline"));

    await expect(harness.find("flag")).resolves.toMatchObject({ enabled: false });
    await expect(harness.find("absent")).resolves.toBeNull();
    harness.advanceBy(4_999);
    await expect(harness.find("flag")).resolves.toMatchObject({ enabled: false });
    expect(find).toHaveBeenCalledTimes(2);
  });

  /** @scenario "A failed read answers the row this process last read, for five minutes" */
  it("answers unreadable once the last read is five minutes old", async () => {
    const harness = createHarness();
    await harness.find("flag");
    harness.cache.values.clear();
    harness.advanceBy(5 * 60_000);
    vi.spyOn(harness.repository, "findByKey").mockRejectedValue(new Error("offline"));

    await expect(harness.find("flag")).resolves.toBe(UNREADABLE_ROW);
  });

  /** @scenario "A flag marked off when unreadable resolves to off when the store cannot be read" */
  it("answers unreadable to a reader that does not accept the kept row", async () => {
    const harness = createHarness();
    await writeRow(harness.repository, "flag", true);
    await harness.find("flag");
    harness.cache.values.clear();
    harness.advanceBy(5_000);
    vi.spyOn(harness.repository, "findByKey").mockRejectedValue(new Error("offline"));

    await expect(harness.find("flag", { isKeptRowAccepted: false })).resolves.toBe(UNREADABLE_ROW);
    await expect(harness.find("flag")).resolves.toMatchObject({ enabled: true });
  });

  /** @scenario "An operator write is visible to the next resolution" */
  it("invalidates both cache tiers before the next read", async () => {
    const harness = createHarness();
    await writeRow(harness.repository, "flag", false);
    await harness.find("flag");
    await writeRow(harness.repository, "flag", true);

    await harness.store.invalidate("flag");

    await expect(harness.find("flag")).resolves.toMatchObject({ enabled: true });
    expect(harness.cache.deleted).toEqual(["flag"]);
  });

  /** @scenario "An operator write is visible to the next resolution" */
  it("drops the kept row and the rest on invalidate", async () => {
    const harness = createHarness();
    await writeRow(harness.repository, "flag", false);
    await harness.find("flag");
    harness.cache.values.clear();
    harness.advanceBy(5_000);
    const find = vi
      .spyOn(harness.repository, "findByKey")
      .mockRejectedValueOnce(new Error("offline"));
    await harness.find("flag");

    await harness.store.invalidate("flag");
    find.mockRejectedValueOnce(new Error("offline"));

    await expect(harness.find("flag")).resolves.toBe(UNREADABLE_ROW);
    expect(find).toHaveBeenCalledTimes(2);
  });

  /** @scenario "An operator write is visible to the next resolution" */
  it.each([
    ["fails", (settle: Deferred) => settle.reject(new Error("offline"))],
    ["answers the row from before the write", (settle: Deferred) => settle.resolve(OLD_ROW)],
  ])(
    "reads the operator write after a read in flight across its invalidate %s",
    async (_, settle) => {
      const harness = createHarness();
      await writeRow(harness.repository, "flag", false);
      await harness.find("flag");
      harness.cache.values.clear();
      harness.advanceBy(5_000);
      const inFlight = deferred();
      const find = vi.spyOn(harness.repository, "findByKey").mockReturnValueOnce(inFlight.promise);
      const read = harness.find("flag");

      await writeRow(harness.repository, "flag", true);
      await harness.store.invalidate("flag");
      settle(inFlight);
      await read;

      await expect(harness.find("flag")).resolves.toMatchObject({ enabled: true });
      expect(find).toHaveBeenCalledTimes(2);
    },
  );

  /** @scenario "An operator write is visible to the next resolution" */
  it("reads the operator write after a shared-cache read in flight across its invalidate", async () => {
    const harness = createHarness();
    harness.cache.values.set("flag", { row: OLD_ROW });
    const slot = deferred<FeatureFlagCacheSlot | undefined>();
    vi.spyOn(harness.cache, "findSlot").mockReturnValueOnce(slot.promise);
    const read = harness.find("flag");

    await writeRow(harness.repository, "flag", true);
    await harness.store.invalidate("flag");
    slot.resolve({ row: OLD_ROW });
    await read;

    await expect(harness.find("flag")).resolves.toMatchObject({ enabled: true });
  });

  /** @scenario "An operator write is visible to the next resolution" */
  it("leaves no old row in either tier when a shared-cache write crosses an invalidate", async () => {
    const harness = createHarness();
    await writeRow(harness.repository, "flag", false);
    const stored = deferred<void>();
    const set = vi.spyOn(harness.cache, "set").mockImplementationOnce(async (key, slot) => {
      await stored.promise;
      harness.cache.values.set(key, slot);
    });
    const read = harness.find("flag");
    await vi.waitFor(() => expect(set).toHaveBeenCalledOnce());

    await writeRow(harness.repository, "flag", true);
    await harness.store.invalidate("flag");
    stored.resolve();
    await read;

    await expect(harness.find("flag")).resolves.toMatchObject({ enabled: true });
  });

  /** @scenario "An operator write is visible to the next resolution" */
  it("keeps no old row from a read that starts while a crossed shared-cache write lands", async () => {
    const harness = createHarness();
    await writeRow(harness.repository, "flag", false);
    const stored = deferred<void>();
    let overlapping: Promise<unknown> = Promise.resolve();
    const set = vi.spyOn(harness.cache, "set").mockImplementationOnce(async (key, slot) => {
      await stored.promise;
      harness.cache.values.set(key, slot);
      overlapping = harness.find("flag");
    });
    const read = harness.find("flag");
    await vi.waitFor(() => expect(set).toHaveBeenCalledOnce());

    await writeRow(harness.repository, "flag", true);
    await harness.store.invalidate("flag");
    stored.resolve();
    await read;
    await overlapping;
    harness.advanceBy(5_000);
    vi.spyOn(harness.repository, "findByKey").mockRejectedValue(new Error("offline"));

    await expect(harness.find("flag")).resolves.not.toMatchObject({ enabled: false });
  });

  /** @scenario "A failed read answers the row this process last read, for five minutes" */
  it("measures the five minutes when a slow read fails, not when it started", async () => {
    const harness = createHarness();
    await writeRow(harness.repository, "flag", false);
    await harness.find("flag");
    harness.cache.values.clear();
    harness.advanceBy(4 * 60_000);
    vi.spyOn(harness.repository, "findByKey").mockImplementationOnce(async () => {
      harness.advanceBy(60_000);
      throw new Error("connection timed out");
    });

    await expect(harness.find("flag")).resolves.toBe(UNREADABLE_ROW);
  });

  /** @scenario "A failed read answers the row this process last read, for five minutes" */
  it("starts the five minutes when a slow read returns, not when it started", async () => {
    const harness = createHarness();
    await writeRow(harness.repository, "flag", false);
    const slow = vi.spyOn(harness.repository, "findByKey").mockImplementationOnce(async () => {
      harness.advanceBy(60_000);
      return OLD_ROW;
    });
    await harness.find("flag");
    harness.cache.values.clear();
    harness.advanceBy(4 * 60_000 + 30_000);
    slow.mockRejectedValue(new Error("offline"));

    await expect(harness.find("flag")).resolves.toMatchObject({ enabled: false });
  });

  it("prunes the oldest local row when the process cache exceeds its bound", async () => {
    const harness = createHarness();
    const find = vi.spyOn(harness.repository, "findByKey");

    for (let index = 0; index <= 5_000; index += 1) {
      const key = `flag-${index}`;
      await writeRow(harness.repository, key, true);
      await harness.find(key);
    }
    harness.cache.values.clear();
    find.mockClear();

    await harness.find("flag-5000");
    await harness.find("flag-0");

    expect(find).toHaveBeenCalledOnce();
    expect(find).toHaveBeenCalledWith("flag-0");
  });
});
