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
import { TraceRemovalsStore } from "../../eventing/trace-removals.store.ts";
import { TRACE_ERASURE_MARK_AGE_MS } from "../../rules/trace-removal.rules.ts";
import { TraceErasureJobService } from "../trace-erasure-job.service.ts";
import type { TraceRemovalCommandsService } from "../trace-removal-commands.service.ts";

type JobDeps = Parameters<typeof TraceErasureJobService.create>[0];

function setup() {
  const removals = MemoryTraceRemovalRepository.create();
  const storage = MemoryTraceErasureStorageRepository.create();
  let now = 0;
  const marks = TraceRemovalsStore.create({ removals, now: () => now });
  const mediaErased: string[][] = [];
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
    storedObjects: createApiFixture<JobDeps["storedObjects"]>({
      deleteOwnerObjects: async ({ ownerIds }) => void mediaErased.push([...ownerIds]) as never,
    }),
    now: () => now,
  });
  const marked = {
    requestId: "traceerasure_1",
    organizationId: "acme",
    projectId: "triage",
    requestedByUserId: "user-ana",
    traceIds: ["trace-1", "trace-2"],
    chunk: { index: 0, count: 1 },
  };
  return {
    storage,
    sent,
    mediaErased,
    advance: (ms: number) => {
      now += ms;
    },
    /** Writes the row as the projection does; its event happened at 0. */
    mark: (traceId: string) =>
      marks.append({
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
    erase: () => job.eraseMarkedChunk(marked),
    eraseMedia: () => job.eraseMarkedMedia({ marked, markedEventId: "event-1" }),
  };
}

describe("TraceErasureJobService", () => {
  describe("given a chunk whose traces are not all marked yet", () => {
    /** @scenario The erasure waits until every trace reads as deleted */
    it("erases nothing until the last mark is stored", async () => {
      const { storage, sent, mark, advance, erase } = setup();
      await mark("trace-1");
      advance(TRACE_ERASURE_MARK_AGE_MS);

      await expect(erase()).rejects.toMatchObject({ name: "TraceErasureMarksBehindError" });
      expect(storage.erased).toEqual([]);
      expect(sent).toEqual([]);

      await mark("trace-2");
      advance(TRACE_ERASURE_MARK_AGE_MS);
      await erase();

      expect(storage.erased).toEqual([{ tenantId: "triage", traceIds: ["trace-1", "trace-2"] }]);
      expect(sent).toEqual(["started", "erased"]);
    });
  });

  describe("given marks written long after the request", () => {
    /** @scenario Traces recorded as deleted late are erased once every process knows of it */
    it("erases once no process can believe an answer from before them", async () => {
      const { storage, mark, advance, erase } = setup();
      advance(10 * TRACE_ERASURE_MARK_AGE_MS);
      await mark("trace-1");
      await mark("trace-2");

      advance(TRACE_ERASURE_MARK_AGE_MS - 1);
      await expect(erase()).rejects.toMatchObject({ name: "TraceErasureMarksBehindError" });
      expect(storage.erased).toEqual([]);

      advance(1);
      await erase();
      expect(storage.erased).toHaveLength(1);
    });

    /** @scenario The traces' media waits for the same record of the deletion */
    it("keeps the media until then too", async () => {
      const { mediaErased, sent, mark, advance, eraseMedia } = setup();
      await mark("trace-1");
      advance(TRACE_ERASURE_MARK_AGE_MS);
      await expect(eraseMedia()).rejects.toMatchObject({ name: "TraceErasureMarksBehindError" });

      await mark("trace-2");
      await expect(eraseMedia()).rejects.toMatchObject({ name: "TraceErasureMarksBehindError" });
      expect(mediaErased).toEqual([]);

      advance(TRACE_ERASURE_MARK_AGE_MS);
      await eraseMedia();
      expect(mediaErased).toEqual([["trace-1", "trace-2"]]);
      expect(sent).toEqual(["erased"]);
    });
  });
});
