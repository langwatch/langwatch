/**
 * @vitest-environment node
 * The failed erasure requests staff see and retry (ADR-217 §9).
 * Spec: modules/trace/specs/trace-removal.feature
 */
import { describe, expect, it, vi } from "vitest";

import { MemoryTraceErasureRequestRepository } from "../../../../repositories/memory/memory.trace-erasure-request.repository.ts";
import { initialErasureRequestState } from "../../rules/trace-erasure-request.rules.ts";
import { TraceErasureFailedService } from "../trace-erasure-failed.service.ts";

const ORG = "org-acme";
const PROJECT = "support-agent";
const REQUEST = "traceerasure_2xY7K2Q";

type Timeline = ReturnType<typeof initialErasureRequestState>["timeline"];

const FAILED_AGAIN: Timeline = [
  { at: 20, kind: "failed", owner: "marking", detail: "read refused" },
  { at: 30, kind: "retried" },
  { at: 40, kind: "failed", owner: "marking", detail: "read refused" },
  { at: 50, kind: "failed", owner: "evaluation", detail: "read refused" },
];

/** One failed request whose marking stopped after its first page, and the service over it. */
async function markingStopped(timeline = FAILED_AGAIN) {
  const requests = MemoryTraceErasureRequestRepository.create();
  await requests.storeProjection({
    projection: {
      state: {
        ...initialErasureRequestState(),
        requestId: REQUEST,
        organizationId: ORG,
        requestedByUserId: "user-ana",
        subjectKind: "user_id",
        subjectUserId: "cust_8812",
        projectIds: [PROJECT],
        traceCount: 700,
        requestedAt: 10,
        status: "failed",
        timeline,
        progress: {
          [PROJECT]: {
            chunkCount: null,
            erasedLogged: false,
            chunks: {},
            markingFailure: { nextChunkIndex: 1, afterTraceId: "trace-500" },
          },
        },
      },
      cursor: { acceptedAt: 1, eventId: "event-1" },
      occurredAt: 1,
      createdAt: 1,
      updatedAt: 1,
      version: "2026-12-02",
    },
  });
  const retryFailedChunks = vi.fn(async () => ({ requestId: REQUEST, retriedChunkCount: 1 }));
  const failed = TraceErasureFailedService.create({ requests, recovery: { retryFailedChunks } });
  return { failed, retryFailedChunks };
}

describe("TraceErasureFailedService", () => {
  describe("given a failed request whose traces were not all marked", () => {
    /** @scenario A request whose marking stopped is listed as failed without a module */
    it("says the project's marking stopped, since when it waits and how often it was retried", async () => {
      const { failed } = await markingStopped();

      expect(await failed.findFailedErasures({ organizationId: ORG })).toEqual([
        {
          requestId: REQUEST,
          requestedAt: 10,
          failedAt: 40,
          retries: 1,
          traceCount: 700,
          erasedTraceCount: 0,
          projects: [
            { projectId: PROJECT, failedChunks: 0, failedOwners: [], isMarkingStopped: true },
          ],
        },
      ]);
    });

    it("gives the earlier failure's time when the Retry left that failure out", async () => {
      const { failed } = await markingStopped(FAILED_AGAIN.slice(0, 2));

      const [request] = await failed.findFailedErasures({ organizationId: ORG });

      expect(request?.failedAt).toBe(20);
    });

    /** @scenario Staff cannot retry a request the organization does not have */
    it("refuses its retry for another organization, and records none", async () => {
      const { failed, retryFailedChunks } = await markingStopped();

      await expect(
        failed.retryFailedErasure({
          organizationId: "org-globex",
          requestId: REQUEST,
          callerUserId: "user-olivia",
        }),
      ).rejects.toMatchObject({ code: "not_found" });
      expect(await failed.findFailedErasures({ organizationId: "org-globex" })).toEqual([]);
      expect(retryFailedChunks).not.toHaveBeenCalled();
    });
  });
});
