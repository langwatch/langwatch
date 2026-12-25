/**
 * @vitest-environment node
 * The erase job waits for the marks that late writes are checked against (ADR-217 §9.15).
 * Spec: modules/trace/specs/trace-removal.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryTraceErasureRequestRepository } from "../../../../repositories/memory/memory.trace-erasure-request.repository.ts";
import { MemoryTraceErasureStorageRepository } from "../../../../repositories/memory/memory.trace-erasure-storage.repository.ts";
import { MemoryTraceRemovalRepository } from "../../../../repositories/memory/memory.trace-removal.repository.ts";
import { TraceErasureJobService } from "../trace-erasure-job.service.ts";
import type { TraceRemovalCommandsService } from "../trace-removal-commands.service.ts";

type JobDeps = Parameters<typeof TraceErasureJobService.create>[0];

function setup() {
  const removals = MemoryTraceRemovalRepository.create();
  const storage = MemoryTraceErasureStorageRepository.create();
  const sent: string[] = [];
  const sender = (name: string) => ({ send: async () => void sent.push(name) });
  const job = TraceErasureJobService.create({
    storage,
    removals,
    requests: MemoryTraceErasureRequestRepository.create(),
    commands: createApiFixture<TraceRemovalCommandsService>({
      erasure: createApiFixture<TraceRemovalCommandsService["erasure"]>({
        recordErasingStarted: sender("started") as never,
        recordTracesErased: sender("erased") as never,
      }),
    }),
    storedObjects: createApiFixture<JobDeps["storedObjects"]>(),
  });
  return {
    storage,
    sent,
    mark: (traceId: string) =>
      removals.insertRows({
        tenantId: "triage",
        rows: [
          {
            tenantId: "triage",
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
    erase: () =>
      job.eraseMarkedChunk({
        requestId: "traceerasure_1",
        organizationId: "acme",
        projectId: "triage",
        requestedByUserId: "user-ana",
        traceIds: ["trace-1", "trace-2"],
        chunk: { index: 0, count: 1 },
      }),
  };
}

describe("TraceErasureJobService", () => {
  describe("given a chunk whose traces are not all marked yet", () => {
    /** @scenario The erasure waits until every trace reads as deleted */
    it("erases nothing until the last mark is stored", async () => {
      const { storage, sent, mark, erase } = setup();
      await mark("trace-1");

      await expect(erase()).rejects.toMatchObject({ name: "TraceErasureMarksBehindError" });
      expect(storage.erased).toEqual([]);
      expect(sent).toEqual([]);

      await mark("trace-2");
      await erase();

      expect(storage.erased).toEqual([{ tenantId: "triage", traceIds: ["trace-1", "trace-2"] }]);
      expect(sent).toEqual(["started", "erased"]);
    });
  });
});
