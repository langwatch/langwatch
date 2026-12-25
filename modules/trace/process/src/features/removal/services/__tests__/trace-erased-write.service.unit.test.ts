/**
 * @vitest-environment node
 * A write of queued work checks the erasures first, and again when it was slow (ADR-217 §9).
 * Spec: modules/trace/specs/trace-removal.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryTraceErasureStorageRepository } from "../../../../repositories/memory/memory.trace-erasure-storage.repository.ts";
import { MemoryTraceRemovalRepository } from "../../../../repositories/memory/memory.trace-removal.repository.ts";
import {
  BUFFERED_INSERT_LANDS_WITHIN_MS,
  ERASED_CLEANUP_ATTEMPTS,
  ERASED_RECHECK_AFTER_MS,
  TraceErasedWriteService,
} from "../trace-erased-write.service.ts";

const TENANT = "triage";

function setup() {
  const removals = MemoryTraceRemovalRepository.create();
  const storage = MemoryTraceErasureStorageRepository.create();
  let now = 1_000;
  let whileWaiting = (_ms: number): void => undefined;
  const writes = TraceErasedWriteService.create({
    removals,
    storage,
    now: () => now,
    wait: async (ms) => whileWaiting(ms),
  });
  const rowsLeft = async (traceId: string) =>
    (await storage.countRows({ tenantId: TENANT, traceIds: [traceId] })).get(traceId) ?? 0;
  const written: string[] = [];
  return {
    removals,
    storage,
    written,
    rowsLeft,
    onWait: (react: (ms: number) => void) => {
      whileWaiting = react;
    },
    markDeleted: (traceId: string, tenantId = TENANT) =>
      removals.insertRows({
        tenantId,
        rows: [
          {
            tenantId,
            traceId,
            state: "deleted",
            occurredAt: 0,
            removedAt: 0,
            removedByUserId: "user-ana",
            eraseAt: null,
            requestId: "traceerasure_1",
            updatedAt: 0,
          },
        ],
      }),
    write: ({
      traceIds,
      takesMs = 0,
      meanwhile,
      failsWith,
      tenantId = TENANT,
    }: {
      traceIds: string[];
      takesMs?: number;
      meanwhile?: () => Promise<void>;
      failsWith?: Error;
      tenantId?: string;
    }) =>
      writes.write({
        tenantId,
        records: traceIds,
        traceIdOf: (traceId) => traceId,
        write: async (kept) => {
          await meanwhile?.();
          now += takesMs;
          written.push(...kept);
          for (const traceId of kept) storage.seedRows({ tenantId, traceId, rows: 1 });
          if (failsWith) throw failsWith;
        },
      }),
  };
}

describe("TraceErasedWriteService", () => {
  describe("given a batch that names an erased trace", () => {
    it("writes the records of the other traces only", async () => {
      const { written, markDeleted, write } = setup();
      await markDeleted("trace-gone");

      await write({ traceIds: ["trace-gone", "trace-kept", "trace-gone"] });

      expect(written).toEqual(["trace-kept"]);
    });

    it("writes nothing when every record is of an erased trace", async () => {
      const { written, markDeleted, write } = setup();
      await markDeleted("trace-gone");

      await write({ traceIds: ["trace-gone"] });

      expect(written).toEqual([]);
    });
  });

  describe("given a trace deleted while its write runs", () => {
    /** @scenario A write that its trace's deletion overtakes is erased once it is stored */
    it("erases it when the write took longer than the owners wait", async () => {
      const { storage, markDeleted, write } = setup();

      await write({
        traceIds: ["trace-gone", "trace-kept"],
        takesMs: ERASED_RECHECK_AFTER_MS,
        meanwhile: () => markDeleted("trace-gone"),
      });

      expect(storage.erased).toEqual([{ tenantId: TENANT, traceIds: ["trace-gone"] }]);
    });

    it("leaves a quick write to the erasure, which starts after it", async () => {
      const { storage, markDeleted, write } = setup();

      await write({
        traceIds: ["trace-gone"],
        takesMs: ERASED_RECHECK_AFTER_MS - 1,
        meanwhile: () => markDeleted("trace-gone"),
      });

      expect(storage.erased).toEqual([]);
    });

    /** @scenario A summary ClickHouse stores a moment after the write answers is erased too */
    it("erases a row that lands a moment after the write was answered", async () => {
      const { storage, markDeleted, onWait, write, rowsLeft } = setup();
      const waits: number[] = [];
      onWait((ms) => {
        waits.push(ms);
        storage.seedRows({ tenantId: TENANT, traceId: "trace-gone", rows: 1 });
      });

      await write({
        traceIds: ["trace-gone"],
        takesMs: ERASED_RECHECK_AFTER_MS,
        meanwhile: () => markDeleted("trace-gone"),
      });

      expect(waits).toEqual([BUFFERED_INSERT_LANDS_WITHIN_MS]);
      expect(await rowsLeft("trace-gone")).toBe(0);
    });

    it("erases what a slow write stored before it failed", async () => {
      const { markDeleted, write, rowsLeft } = setup();

      const failing = write({
        traceIds: ["trace-gone"],
        takesMs: ERASED_RECHECK_AFTER_MS,
        meanwhile: () => markDeleted("trace-gone"),
        failsWith: new Error("the insert timed out"),
      });

      await expect(failing).rejects.toThrow("the insert timed out");
      expect(await rowsLeft("trace-gone")).toBe(0);
    });
  });

  describe("given the erase after a slow write is refused", () => {
    const slowWrite = (over: ReturnType<typeof setup>) =>
      over.write({
        traceIds: ["trace-gone"],
        takesMs: ERASED_RECHECK_AFTER_MS,
        meanwhile: () => over.markDeleted("trace-gone"),
      });

    it("asks again for the erase alone, and does not write twice", async () => {
      const over = setup();
      over.storage.failNext();

      await slowWrite(over);

      expect(await over.rowsLeft("trace-gone")).toBe(0);
      expect(over.written).toEqual(["trace-gone"]);
    });

    /** @scenario A retried write leaves nothing of a trace deleted since its first attempt */
    it("fails the write while the erase fails, and its retry erases the rows", async () => {
      const over = setup();
      over.storage.failNext(ERASED_CLEANUP_ATTEMPTS + 1);

      await expect(slowWrite(over)).rejects.toThrow("did not answer the delete");
      expect(await over.rowsLeft("trace-gone")).toBe(1);
      await expect(over.write({ traceIds: ["trace-gone"] })).rejects.toThrow(
        "did not answer the delete",
      );
      await over.write({ traceIds: ["trace-gone"] });

      expect(await over.rowsLeft("trace-gone")).toBe(0);
      expect(over.written).toEqual(["trace-gone"]);
    });
  });

  describe("given a worker that stopped after its write and before the check", () => {
    /** @scenario A worker that stops after storing a deleted trace leaves nothing once retried */
    it("erases the rows on the next delivery, and writes the batch's other traces", async () => {
      const { storage, markDeleted, write, written, rowsLeft } = setup();
      storage.seedRows({ tenantId: TENANT, traceId: "trace-gone", rows: 3 });
      await markDeleted("trace-gone");

      await write({ traceIds: ["trace-gone", "trace-kept"] });

      expect(await rowsLeft("trace-gone")).toBe(0);
      expect(written).toEqual(["trace-kept"]);
    });

    it("deletes nothing when the late write finds no rows", async () => {
      const { storage, markDeleted, write } = setup();
      await markDeleted("trace-gone");

      await write({ traceIds: ["trace-gone"] });

      expect(storage.erased).toEqual([]);
    });

    it("shares one erase between the late writes that wait for it", async () => {
      const { storage, markDeleted, write, rowsLeft } = setup();
      const traceIds = ["trace-1", "trace-2", "trace-3", "trace-4"];
      for (const traceId of traceIds) {
        storage.seedRows({ tenantId: TENANT, traceId, rows: 1 });
        await markDeleted(traceId);
      }

      await Promise.all(traceIds.map((traceId) => write({ traceIds: [traceId] })));

      expect(storage.erased.length).toBeLessThanOrEqual(2);
      expect(await Promise.all(traceIds.map(rowsLeft))).toEqual([0, 0, 0, 0]);
    });
  });

  describe("given a late write that asks while another's rows are being counted", () => {
    /** Holds the first count open, so a second write asks while it runs. */
    async function countHeldOpen() {
      const over = setup();
      await over.markDeleted("trace-1");
      await over.markDeleted("trace-2");
      over.storage.seedRows({ tenantId: TENANT, traceId: "trace-1", rows: 1 });
      let countStarted = () => {};
      const counting = new Promise<void>((resolve) => {
        countStarted = resolve;
      });
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const countRows = over.storage.countRows.bind(over.storage);
      over.storage.countRows = async (input) => {
        const counted = await countRows(input);
        countStarted();
        await held;
        return counted;
      };
      const first = over.write({ traceIds: ["trace-1"] });
      await counting;
      over.storage.seedRows({ tenantId: TENANT, traceId: "trace-2", rows: 1 });
      const second = over.write({ traceIds: ["trace-2"] });
      // The second write looks its trace up first; this lets it ask before the count is released.
      await new Promise((resolve) => setImmediate(resolve));
      return { ...over, first, second, release };
    }

    /** @scenario Late writes that ask during an erase get one of their own */
    it("counts again for it, since the running count may have missed its rows", async () => {
      const { first, second, release, storage, rowsLeft } = await countHeldOpen();

      release();
      await Promise.all([first, second]);

      expect(await rowsLeft("trace-2")).toBe(0);
      expect(storage.erased.map(({ traceIds }) => traceIds)).toEqual([["trace-1"], ["trace-2"]]);
    });

    /** @scenario Late writes that ask during an erase get one of their own */
    it("does not fail it when the first one's erase fails", async () => {
      const { first, second, release, storage, rowsLeft } = await countHeldOpen();
      storage.failNext();

      release();

      await expect(first).rejects.toThrow("did not answer the delete");
      await second;
      expect(await rowsLeft("trace-2")).toBe(0);
    });
  });

  describe("given a batch whose deleted trace still has rows that cannot be erased", () => {
    /** @scenario A refused erase does not repeat the write of the batch's other traces */
    it("writes nothing on that attempt, and the others once on the next", async () => {
      const { storage, markDeleted, write, written } = setup();
      storage.seedRows({ tenantId: TENANT, traceId: "trace-gone", rows: 1 });
      await markDeleted("trace-gone");
      storage.failNext();
      const batch = { traceIds: ["trace-gone", "trace-kept"] };

      await expect(write(batch)).rejects.toThrow("did not answer the delete");
      expect(written).toEqual([]);
      await write(batch);

      expect(written).toEqual(["trace-kept"]);
    });
  });

  describe("given the same trace id in two projects, deleted in one", () => {
    it("writes the other project's, whichever was asked for first", async () => {
      const { markDeleted, write, written } = setup();
      await markDeleted("trace-gone");
      await markDeleted("trace-other", "sales");

      await write({ traceIds: ["trace-gone"], tenantId: "sales" });
      await write({ traceIds: ["trace-gone"] });

      expect(written).toEqual(["trace-gone"]);
    });
  });

  describe("when the store cannot say which traces are erased", () => {
    /** @scenario A late write waits while the deleted traces cannot be read */
    it("fails without writing, so the queue retries it", async () => {
      const { removals, written, write } = setup();
      removals.hasErasedTraces = () => Promise.reject(new Error("ClickHouse is unreachable"));

      await expect(write({ traceIds: ["trace-kept"] })).rejects.toThrow(
        "ClickHouse is unreachable",
      );
      expect(written).toEqual([]);
    });
  });
});
