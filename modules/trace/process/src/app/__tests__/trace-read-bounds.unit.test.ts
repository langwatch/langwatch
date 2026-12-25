/**
 * @vitest-environment node
 * The tier-effective request bounds: page sizes clamp to the plan's bound unless
 * the caller names a bound to refuse above; id arrays above it refuse.
 */
import type { RequestBoundKey } from "@langwatch/plans";
import type { ProjectApi } from "@langwatch/project-contract";
import type { StoredObjectApi } from "@langwatch/stored-object-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Evaluation, TracesForProjectResult } from "@langwatch/trace-contract";
import { TraceIdsTooManyError } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { ownProof } from "../../__tests__/support/authorization-proofs.fixture.ts";
import { MemoryNullTraceBraidReadsRepository } from "../../features/braid/repositories/memory/memory.null-trace-braid-reads.repository.ts";
import type { TraceSpanCostSuggestion } from "../../features/span/services/span-cost-suggestion.service.ts";
import { MemoryTraceEvaluationRunsRepository } from "../../repositories/memory/memory.trace-evaluation-runs.repository.ts";
import type { TraceLegacyRead } from "../../services/trace-viewer.service.ts";
import type { TraceService as TraceTreeService } from "../../services/trace.service.ts";
import {
  TraceModule,
  type TraceEditOverlayStore,
  type TraceSummaryReader,
  type TracesListReader,
  type TracesSessionGroupsReader,
  type TracesSpanReader,
} from "../trace.app.ts";
import { braidTwins } from "./support/trace-app.harness.ts";
import { createTraceTestRequestBounds } from "./trace-bounds.fixture.ts";

const PROTECTIONS = { canSeeCosts: true };
const QUERY = { projectId: "project-1", startDate: 1_000, endDate: 2_000 };

function tracePage(): TracesForProjectResult {
  return { groups: [], totalHits: 0, traceChecks: {} };
}

function harness(
  tier: "free" | "paid" | "enterprise",
  overrides: Partial<Record<RequestBoundKey, number>> = {},
) {
  const getAllTracesForProject = vi.fn<TraceLegacyRead["getAllTracesForProject"]>(async () =>
    tracePage(),
  );
  const getTracesWithSpans = vi.fn<TraceLegacyRead["getTracesWithSpans"]>(async () => []);
  const getTracesWithSpansByThreadIds = vi.fn<TraceLegacyRead["getTracesWithSpansByThreadIds"]>(
    async () => [],
  );
  const getEvaluationsMultiple = vi.fn<TraceLegacyRead["getEvaluationsMultiple"]>(
    async () => ({}) as Record<string, Evaluation[]>,
  );
  const read: Partial<TraceLegacyRead> = {
    getAllTracesForProject,
    getTracesWithSpans,
    getTracesWithSpansByThreadIds,
    getEvaluationsMultiple,
  };
  const summary: TraceSummaryReader = { getByTraceId: async () => ({}) as never };
  const findTraceHeadlines = vi.fn(async () => []);

  const app = TraceModule.fromDependencies({
    ...braidTwins(),
    authorizeRead: async ({ projectId }) => ownProof({ projectId }),
    storedObjects: createApiFixture<StoredObjectApi>(),
    spanCostSuggestions: createApiFixture<TraceSpanCostSuggestion>(),
    traces: {
      braidReads: MemoryNullTraceBraidReadsRepository.create(),
      erasedIngest: {
        currentErasedTraceIds: async () => new Set(),
        knownErasedTraceIds: async () => new Set(),
        confirmedErasedTraceIds: async () => new Set(),
      },
      existence: {
        findProjectsHoldingTrace: async () => [],
        findProjectsHoldingRemovedTraces: async () => [],
        findExistingTraceIds: async ({ traceIds }) => [...traceIds],
        countUsage: async () => ({ traces: 0, spans: 0 }),
        findTraceCosts: async () => [],
        findTraceHeadlines,
        findTraceStartTimes: async () => [],
        countTracesByProject: async () => [],
        countLateTraces: async ({ since }) => since.map(() => 0),
        findTracePresence: async () => [],
      },
      read: read as TraceLegacyRead,
      spans: {} as TracesSpanReader,
      summary,
      list: {} as TracesListReader,
      sessionGroups: {} as TracesSessionGroupsReader,
      tree: {} as TraceTreeService,
      logRecords: { getLogsByTraceId: async () => [] },
      canonicalisation: {} as never,
      editOverlay: {} as TraceEditOverlayStore,
      changeTraceName: async () => undefined,
    },
    broadcast: {
      getTenantEmitter: () => {
        throw new Error("no read in this suite subscribes");
      },
      cleanupTenantEmitter: () => undefined,
    },
    evaluationRuns: MemoryTraceEvaluationRunsRepository.create(),
    share: {} as never,
    projects: {
      getOrganizationId: async (projectId: string) => `organization-of-${projectId}`,
    } as ProjectApi,
    requestBounds: createTraceTestRequestBounds(tier, overrides),
    exportBounds: null,
  });

  return {
    app,
    getAllTracesForProject,
    getTracesWithSpans,
    getTracesWithSpansByThreadIds,
    getEvaluationsMultiple,
    findTraceHeadlines,
  };
}

const ids = (count: number) => Array.from({ length: count }, (_, index) => `trace-${index}`);

describe("trace read bounds", () => {
  describe("when a caller names a page size", () => {
    it.each([
      ["free", 1500, 1000],
      ["paid", 2500, 2000],
      ["enterprise", 4500, 4000],
    ] as const)(
      "clamps a %s-tier caller's pageSize %i to %i",
      async (tier, requested, expected) => {
        const { app, getAllTracesForProject } = harness(tier);

        await app.listTraces({
          query: { ...QUERY, pageSize: requested },
          protections: PROTECTIONS,
        });

        expect(getAllTracesForProject.mock.calls[0]?.[0]).toMatchObject({ pageSize: expected });
      },
    );

    it("leaves an absent page size on the repository default", async () => {
      const { app, getAllTracesForProject } = harness("free");

      await app.listTraces({ query: { ...QUERY }, protections: PROTECTIONS });

      expect(getAllTracesForProject.mock.calls[0]?.[0]).not.toHaveProperty("pageSize");
    });

    it("clamps the sample read's explicit page size too", async () => {
      const { app, getAllTracesForProject } = harness("free");

      await app.readSampleTraces({ query: QUERY, protections: PROTECTIONS, pageSize: 5000 });

      expect(getAllTracesForProject.mock.calls[0]?.[0]).toMatchObject({ pageSize: 1000 });
    });
  });

  describe("when the caller asks to refuse above a named bound", () => {
    const refused = (meta: Record<string, unknown>) => ({
      code: "trace_page_size_too_large",
      meta: expect.objectContaining(meta),
    });

    /** @scenario "A trace list read above the caller's plan bound is refused by name" */
    it("refuses a free-tier list page of 1001 naming the bound 1000, and reads 1000", async () => {
      const { app, getAllTracesForProject } = harness("free");
      const list = (pageSize: number) =>
        app.listTraces({
          query: { ...QUERY, pageSize },
          protections: PROTECTIONS,
          options: { refuseAbove: "tracesPageSizeMax" },
        });

      await expect(list(1001)).rejects.toMatchObject(
        refused({ maxPageSize: 1000, bound: "tracesPageSizeMax" }),
      );
      expect(getAllTracesForProject).not.toHaveBeenCalled();
      await list(1000);
      expect(getAllTracesForProject.mock.calls[0]?.[0]).toMatchObject({ pageSize: 1000 });
    });

    /** @scenario "A paid plan keeps its larger trace list page" */
    it("reads a paid-tier list page of 2000 unclamped and refuses 2001", async () => {
      const { app, getAllTracesForProject } = harness("paid");
      const list = (pageSize: number) =>
        app.listTraces({
          query: { ...QUERY, pageSize },
          protections: PROTECTIONS,
          options: { refuseAbove: "tracesPageSizeMax" },
        });

      await list(2000);

      expect(getAllTracesForProject.mock.calls[0]?.[0]).toMatchObject({ pageSize: 2000 });
      await expect(list(2001)).rejects.toMatchObject(refused({ maxPageSize: 2000 }));
    });

    /** @scenario "A trace download above the plan's download bound is refused by name" */
    it("reads a free-tier download of 10 000 unclamped and refuses 10 001", async () => {
      const { app, getAllTracesForProject } = harness("free");
      const download = (pageSize: number) =>
        app.listTraces({
          query: { ...QUERY, pageSize },
          protections: PROTECTIONS,
          options: { downloadMode: true, refuseAbove: "tracesDownloadPageSizeMax" },
        });

      await download(10_000);

      expect(getAllTracesForProject.mock.calls[0]?.[0]).toMatchObject({ pageSize: 10_000 });
      await expect(download(10_001)).rejects.toMatchObject(
        refused({ maxPageSize: 10_000, bound: "tracesDownloadPageSizeMax" }),
      );
    });

    it("leaves an absent page size on the repository default", async () => {
      const { app, getAllTracesForProject } = harness("free");

      await app.listTraces({
        query: { ...QUERY },
        protections: PROTECTIONS,
        options: { refuseAbove: "tracesPageSizeMax" },
      });

      expect(getAllTracesForProject.mock.calls[0]?.[0]).not.toHaveProperty("pageSize");
    });
  });

  describe("when a spans search names its page against the spans bound", () => {
    const refused = (meta: Record<string, unknown>) => ({
      code: "trace_page_size_too_large",
      meta: expect.objectContaining(meta),
    });
    const search = (app: ReturnType<typeof harness>["app"], pageSize?: number) =>
      app.listTraces({
        query: { ...QUERY, ...(pageSize === undefined ? {} : { pageSize }) },
        protections: PROTECTIONS,
        options: { includeSpans: true },
      });

    /** @scenario "Public trace search with spans refuses a page above 100 traces" */
    it("refuses 4000 naming the bound 100, and reads 100 as asked", async () => {
      const { app, getAllTracesForProject } = harness("enterprise");

      await expect(search(app, 4000)).rejects.toMatchObject(
        refused({ maxPageSize: 100, bound: "tracesWithSpansPageSizeMax" }),
      );
      await search(app, 100);

      expect(getAllTracesForProject.mock.calls[0]?.[0]).toMatchObject({ pageSize: 100 });
    });

    /** @scenario "Public trace search with spans refuses a page above 100 traces" */
    it("answers pages of the bound when no pageSize is named", async () => {
      const { app, getAllTracesForProject } = harness("free");

      await search(app);

      expect(getAllTracesForProject.mock.calls[0]?.[0]).toMatchObject({ pageSize: 100 });
    });

    /** @scenario "Every trace read with spans is held to the spans page bound" */
    it("refuses a spans download above the spans bound, whatever bound it names", async () => {
      const { app, getAllTracesForProject } = harness("free");
      const download = (pageSize?: number) =>
        app.listTraces({
          query: { ...QUERY, ...(pageSize === undefined ? {} : { pageSize }) },
          protections: PROTECTIONS,
          options: {
            downloadMode: true,
            includeSpans: true,
            refuseAbove: "tracesDownloadPageSizeMax",
          },
        });

      await expect(download(10_000)).rejects.toMatchObject(
        refused({ maxPageSize: 100, bound: "tracesWithSpansPageSizeMax" }),
      );
      await download();

      expect(getAllTracesForProject.mock.calls[0]?.[0]).toMatchObject({ pageSize: 100 });
    });

    /** @scenario "An operator's spans page bound is the one a spans search answers by" */
    it("refuses and defaults by the operator's configured bound", async () => {
      const { app, getAllTracesForProject } = harness("free", { tracesWithSpansPageSizeMax: 10 });

      await expect(search(app, 11)).rejects.toMatchObject(
        refused({ maxPageSize: 10, bound: "tracesWithSpansPageSizeMax" }),
      );
      await search(app);

      expect(getAllTracesForProject.mock.calls[0]?.[0]).toMatchObject({ pageSize: 10 });
    });
  });

  describe("when a caller names trace or thread ids", () => {
    it.each([
      ["free", 1001],
      ["paid", 2001],
      ["enterprise", 4001],
    ] as const)("refuses a %s-tier caller asking for %i trace ids", async (tier, count) => {
      const { app, getTracesWithSpans } = harness(tier);

      await expect(
        app.readTracesWithSpans({
          projectId: "project-1",
          traceIds: ids(count),
          protections: PROTECTIONS,
        }),
      ).rejects.toBeInstanceOf(TraceIdsTooManyError);
      expect(getTracesWithSpans).not.toHaveBeenCalled();
    });

    it("reads exactly the tier number of trace ids", async () => {
      const { app, getTracesWithSpans } = harness("paid");

      await app.readTracesWithSpans({
        projectId: "project-1",
        traceIds: ids(2000),
        protections: PROTECTIONS,
      });

      expect(getTracesWithSpans).toHaveBeenCalledWith({
        authorization: expect.anything(),
        projectId: "project-1",
        traceIds: ids(2000),
        protections: PROTECTIONS,
        opts: { full: true },
      });
    });

    it("refuses thread ids above the tier the same way", async () => {
      const { app, getTracesWithSpansByThreadIds } = harness("free");

      await expect(
        app.readThreadsTraces({
          projectId: "project-1",
          threadIds: ids(1001),
          protections: PROTECTIONS,
        }),
      ).rejects.toBeInstanceOf(TraceIdsTooManyError);
      expect(getTracesWithSpansByThreadIds).not.toHaveBeenCalled();
    });

    /** @scenario "A page of conversations never loses a trace to the read's ceiling" */
    it("passes the caller's ceiling to the thread read, sized by the threads asked for", async () => {
      const { app, getTracesWithSpansByThreadIds } = harness("enterprise");
      const threadIds = ids(200);

      await app.readThreadsTraces({
        projectId: "project-1",
        threadIds,
        protections: PROTECTIONS,
        maxTraces: threadIds.length * 1_000,
      });

      expect(getTracesWithSpansByThreadIds).toHaveBeenCalledWith({
        authorization: expect.anything(),
        projectId: "project-1",
        threadIds,
        protections: PROTECTIONS,
        opts: { full: true, maxTraces: 200_000 },
      });
    });

    it("refuses the evaluations-multiple read above the tier", async () => {
      const { app, getEvaluationsMultiple } = harness("enterprise");

      await expect(
        app.readEvaluations({
          projectId: "project-1",
          traceIds: ids(4001),
          protections: PROTECTIONS,
        }),
      ).rejects.toMatchObject({ name: "TraceIdsTooManyError", meta: { maxIds: 4000 } });
      expect(getEvaluationsMultiple).not.toHaveBeenCalled();
    });
  });

  describe("when a module asks for trace headlines", () => {
    /** @scenario "A headline lookup naming more than 50 traces is refused" */
    it("refuses 51 ids before any read and reads 50", async () => {
      const { app, findTraceHeadlines } = harness("enterprise");

      await expect(
        app.findTraceHeadlines({ projectId: "project-1", traceIds: ids(51) }),
      ).rejects.toMatchObject({ issues: [expect.objectContaining({ code: "too_big" })] });
      expect(findTraceHeadlines).not.toHaveBeenCalled();

      await app.findTraceHeadlines({ projectId: "project-1", traceIds: ids(50) });
      expect(findTraceHeadlines).toHaveBeenCalledTimes(1);
    });
  });
});
