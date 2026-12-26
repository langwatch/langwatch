/**
 * @vitest-environment node
 * What finished erasures left behind, counted and erased again (ADR-217 §9).
 * Spec: modules/trace/specs/trace-removal.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import {
  TRACE_REMOVAL_EVENT_CHUNK_SIZE,
  TRACE_REMOVAL_MAX_TRACE_IDS,
  type TraceErasureStatus,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { MemoryTraceErasureRequestRepository } from "../../../../repositories/memory/memory.trace-erasure-request.repository.ts";
import { MemoryTraceErasureStorageRepository } from "../../../../repositories/memory/memory.trace-erasure-storage.repository.ts";
import { MemoryTraceRemovalRepository } from "../../../../repositories/memory/memory.trace-removal.repository.ts";
import type { RequestTraceErasureCommandData } from "../../eventing/trace-removal.events.ts";
import { initialErasureRequestState } from "../../rules/trace-erasure-request.rules.ts";
import { TraceErasureRepeatService } from "../trace-erasure-repeat.service.ts";
import { TraceRemovalCommandsService } from "../trace-removal-commands.service.ts";

const ORG = "org-acme";
const PROJECT = "support-agent";
const REQUEST = "traceerasure_2xY7K2Q";

type Senders = Parameters<TraceRemovalCommandsService["connectErasure"]>[0];

function compose() {
  const removals = MemoryTraceRemovalRepository.create();
  const requests = MemoryTraceErasureRequestRepository.create();
  const storage = MemoryTraceErasureStorageRepository.create();
  const filed: RequestTraceErasureCommandData[] = [];
  const commands = TraceRemovalCommandsService.create({ role: "test" });
  commands.connectErasure(
    createApiFixture<Senders>({
      requestErasure: {
        send: async (data) => {
          filed.push(data);
        },
      },
    }),
  );
  return {
    filed,
    storage,
    repeats: TraceErasureRepeatService.create({ removals, requests, storage, commands }),
    /** One request with this status, whose traces are marked deleted by it. */
    request: async ({
      requestId = REQUEST,
      traceIds,
      status = "done",
      at = 1,
    }: {
      requestId?: string;
      traceIds: string[];
      status?: TraceErasureStatus;
      at?: number;
    }) => {
      await requests.storeProjection({
        projection: {
          state: {
            ...initialErasureRequestState(),
            requestId,
            organizationId: ORG,
            requestedByUserId: "user-ana",
            reference: "DSR-2291",
            source: "drawer",
            projectIds: [PROJECT],
            traceCount: traceIds.length,
            status,
          },
          cursor: { acceptedAt: at, eventId: `event-${at}` },
          occurredAt: at,
          createdAt: at,
          updatedAt: at,
          version: "2026-12-02",
        },
      });
      await removals.insertRows({
        tenantId: PROJECT,
        rows: traceIds.map((traceId) => ({
          tenantId: PROJECT,
          traceId,
          state: "deleted" as const,
          occurredAt: at,
          removedAt: at,
          removedByUserId: "user-ana",
          eraseAt: null,
          requestId,
          updatedAt: at,
        })),
      });
    },
  };
}

describe("TraceErasureRepeatService", () => {
  describe("given a finished request of two traces, one of which has rows again", () => {
    async function leftBehind() {
      const world = compose();
      await world.request({ traceIds: ["trace-clean", "trace-late"] });
      world.storage.seedRows({ tenantId: PROJECT, traceId: "trace-late", rows: 3 });
      return world;
    }

    /** @scenario Rows left behind by a finished erasure are counted and nothing is filed unless asked */
    it("counts the trace and its rows, and files nothing", async () => {
      const { repeats, filed } = await leftBehind();

      expect(await repeats.repeatErasures({ organizationId: ORG })).toEqual({
        checkedTraces: 2,
        projects: [{ projectId: PROJECT, traces: 1, rows: 3 }],
        requests: [{ requestId: REQUEST, traces: 1, repeatedAs: null }],
        nextCursor: null,
      });
      expect(filed).toEqual([]);
    });

    /** @scenario Repeating a finished erasure files its leftover traces as a new request */
    it("files the leftover trace under the same requester, naming the repeated request", async () => {
      const { repeats, filed } = await leftBehind();

      const { requests } = await repeats.repeatErasures({ organizationId: ORG, start: true });

      expect(filed).toHaveLength(1);
      expect(filed[0]).toMatchObject({
        tenantId: ORG,
        organizationId: ORG,
        requestedByUserId: "user-ana",
        reference: "Repeats DR-7K2Q, DSR-2291",
        subject: { kind: "traces", userId: null },
        projectIds: [PROJECT],
        traceCount: 1,
        selected: [{ projectId: PROJECT, traceIds: ["trace-late"], chunk: { index: 0, count: 1 } }],
      });
      expect(filed[0]?.requestId).not.toBe(REQUEST);
      expect(requests).toEqual([
        { requestId: REQUEST, traces: 1, repeatedAs: filed[0]?.requestId },
      ]);
    });

    /** @scenario Two people who repeat the same finished erasure file one request */
    it("files the same request when two people start the same repeat", async () => {
      const { repeats, filed } = await leftBehind();
      const start = { organizationId: ORG, start: true };

      await Promise.all([repeats.repeatErasures(start), repeats.repeatErasures(start)]);
      await repeats.repeatErasures({ ...start, everyTrace: true });

      const [first, second, everyTrace] = filed;
      expect(second).toEqual(first);
      expect(everyTrace?.requestId).not.toBe(first?.requestId);
    });

    it("files both traces when asked for every trace", async () => {
      const { repeats, filed } = await leftBehind();

      await repeats.repeatErasures({ organizationId: ORG, start: true, everyTrace: true });

      expect(filed[0]?.selected[0]?.traceIds).toEqual(["trace-clean", "trace-late"]);
    });

    it("finds nothing for another organization or project", async () => {
      const { repeats, filed } = await leftBehind();

      for (const asked of [
        { organizationId: "org-globex" },
        { organizationId: ORG, projectId: "other-project" },
      ]) {
        expect(await repeats.repeatErasures({ ...asked, start: true })).toMatchObject({
          checkedTraces: 0,
          requests: [],
        });
      }
      expect(filed).toEqual([]);
    });
  });

  describe("given requests that are running or failed", () => {
    /** @scenario An erasure that is running or failed is not repeated */
    it("leaves their traces out, also one an earlier finished request had deleted", async () => {
      const { repeats, request, storage, filed } = compose();
      await request({ traceIds: ["trace-again"] });
      await request({
        requestId: "running",
        traceIds: ["trace-again", "trace-running"],
        status: "erasing",
        at: 2,
      });
      await request({ requestId: "failed", traceIds: ["trace-failed"], status: "failed", at: 2 });
      for (const traceId of ["trace-again", "trace-running", "trace-failed"]) {
        storage.seedRows({ tenantId: PROJECT, traceId, rows: 1 });
      }

      expect(await repeats.repeatErasures({ organizationId: ORG, start: true })).toEqual({
        checkedTraces: 0,
        projects: [],
        requests: [],
        nextCursor: null,
      });
      expect(filed).toEqual([]);
    });
  });

  describe("given more erased traces than one request may name", () => {
    /** @scenario A check of finished erasures goes on where the previous answer stopped */
    it("checks each trace once over two answers, in chunks an event can carry", async () => {
      const { repeats, request, storage, filed } = compose();
      const traceIds = Array.from(
        { length: TRACE_REMOVAL_MAX_TRACE_IDS + 1 },
        (_, index) => `trace/${String(index).padStart(5, "0")}`,
      );
      await request({ traceIds });
      for (const traceId of traceIds) storage.seedRows({ tenantId: PROJECT, traceId, rows: 1 });

      const first = await repeats.repeatErasures({ organizationId: ORG, start: true });
      const second = await repeats.repeatErasures({
        organizationId: ORG,
        start: true,
        cursor: first.nextCursor ?? undefined,
      });

      expect([first.checkedTraces, second.checkedTraces]).toEqual([TRACE_REMOVAL_MAX_TRACE_IDS, 1]);
      expect(second.nextCursor).toBeNull();
      const chunks = filed.flatMap((request_) => request_.selected);
      expect(chunks.flatMap((chunk) => chunk.traceIds)).toEqual(traceIds);
      expect(chunks[0]?.traceIds).toHaveLength(TRACE_REMOVAL_EVENT_CHUNK_SIZE);
    });
  });
});
