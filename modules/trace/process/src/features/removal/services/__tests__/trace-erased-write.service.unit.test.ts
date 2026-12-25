/**
 * @vitest-environment node
 * A write of queued work checks the erasures first, and again when it was slow (ADR-217 §9).
 * Spec: modules/trace/specs/trace-removal.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryTraceErasureStorageRepository } from "../../../../repositories/memory/memory.trace-erasure-storage.repository.ts";
import { MemoryTraceRemovalRepository } from "../../../../repositories/memory/memory.trace-removal.repository.ts";
import {
  ERASED_CLEANUP_ATTEMPTS,
  ERASED_RECHECK_AFTER_MS,
  TraceErasedWriteService,
} from "../trace-erased-write.service.ts";

const TENANT = "triage";

function setup() {
  const removals = MemoryTraceRemovalRepository.create();
  const storage = MemoryTraceErasureStorageRepository.create();
  let now = 1_000;
  const writes = TraceErasedWriteService.create({
    removals,
    storage,
    now: () => now,
    wait: async () => undefined,
  });
  const rowsLeft = async (traceId: string) =>
    (await storage.countRows({ tenantId: TENANT, traceIds: [traceId] })).get(traceId) ?? 0;
  const written: string[] = [];
  return {
    removals,
    storage,
    written,
    rowsLeft,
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
