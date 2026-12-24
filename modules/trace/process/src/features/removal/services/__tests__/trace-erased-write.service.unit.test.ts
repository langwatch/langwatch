/**
 * @vitest-environment node
 * A write of queued work checks the erasures first, and again when it was slow (ADR-217 §9).
 * Spec: modules/trace/specs/trace-removal.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryTraceErasureStorageRepository } from "../../../../repositories/memory/memory.trace-erasure-storage.repository.ts";
import { MemoryTraceRemovalRepository } from "../../../../repositories/memory/memory.trace-removal.repository.ts";
import { ERASED_RECHECK_AFTER_MS, TraceErasedWriteService } from "../trace-erased-write.service.ts";

const TENANT = "triage";

function setup() {
  const removals = MemoryTraceRemovalRepository.create();
  const storage = MemoryTraceErasureStorageRepository.create();
  let now = 1_000;
  const writes = TraceErasedWriteService.create({ removals, storage, now: () => now });
  const written: string[] = [];
  return {
    removals,
    storage,
    written,
    markDeleted: (traceId: string) =>
      removals.insertRows({
        tenantId: TENANT,
        rows: [
          {
            tenantId: TENANT,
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
    }: {
      traceIds: string[];
      takesMs?: number;
      meanwhile?: () => Promise<void>;
    }) =>
      writes.write({
        tenantId: TENANT,
        records: traceIds,
        traceIdOf: (traceId) => traceId,
        write: async (kept) => {
          await meanwhile?.();
          now += takesMs;
          written.push(...kept);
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
