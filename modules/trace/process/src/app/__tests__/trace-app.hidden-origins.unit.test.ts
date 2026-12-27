import type { PresenceApi } from "@langwatch/presence-contract";
/**
 * The Explorer's hidden origins on the real `TraceModule`: Langy's turns stay
 * out of a regular project's list and counts, and show in the owner's personal one.
 * @see specs/traces-v2/origin-badge-filter.feature
 */
import type { Project, ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { type GetAllTracesForProjectOptions, LANGY_TRACE_ORIGIN } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { ownProof } from "../../__tests__/support/authorization-proofs.fixture.ts";
import { legacyReadAnswering } from "../../features/export/services/__tests__/support/trace-legacy-read.support.ts";
import {
  HIDDEN_ORIGINS_PARAM,
  HIDDEN_ORIGINS_TRACE_IDS_PARAM,
} from "../../rules/trace-filter-hidden-origins.rules.ts";
import type { TraceAppDependencies, TracesListReader } from "../trace.app.ts";
import { createTraceAppHarness } from "./support/trace-app.harness.ts";

const PROJECT_ID = "project-1";
const TIME_RANGE = { from: 1_000, to: 2_000 };
const regularProject = { id: PROJECT_ID, isPersonal: false } as Project;

function harness({ isPersonal }: { isPersonal: boolean | null }) {
  const findById = vi.fn<ProjectApi["findById"]>(async () =>
    isPersonal === null ? null : ({ id: PROJECT_ID, isPersonal } as Project),
  );
  const getFacets = vi.fn<TracesListReader["getFacets"]>(async () => []);
  const app = createTraceAppHarness({
    projects: createApiFixture<ProjectApi>({ findById }, "projects"),
    traces: { list: createApiFixture<TracesListReader>({ getFacets }, "list") },
  });
  return { app, findById, getFacets };
}

async function hiddenOriginsOf(app: ReturnType<typeof harness>["app"]) {
  const { params } = await app.compileExplorerTraceFilter({
    query: "",
    tenantId: PROJECT_ID,
    timeRange: TIME_RANGE,
  });
  return params[HIDDEN_ORIGINS_PARAM];
}

async function statusFacetFilter(harnessed: ReturnType<typeof harness>) {
  await harnessed.app.readFilteredFacets({
    projectId: PROJECT_ID,
    timeRange: TIME_RANGE,
    query: "status:error",
    authorization: ownProof({ projectId: PROJECT_ID }),
  });
  const [call] = harnessed.getFacets.mock.calls;
  return call?.[0].filterFor({ key: "status", table: "trace_summaries" });
}

/** The filter each read of one export is sent: its count first, then its batches. */
async function exportFilters({ traceIds }: { traceIds?: string[] }) {
  const filters: GetAllTracesForProjectOptions["filterWhere"][] = [];
  const app = createTraceAppHarness({
    projects: createApiFixture<ProjectApi>(
      { findById: vi.fn<ProjectApi["findById"]>(async () => regularProject) },
      "projects",
    ),
    protections: createApiFixture<NonNullable<TraceAppDependencies["protections"]>>(
      {
        resolve: async () => ({ canSeeCapturedInput: true, canSeeCapturedOutput: true }),
      },
      "protections",
    ),
    authorizeRead: async () => ownProof({ projectId: PROJECT_ID }),
    exportBounds: {
      assertExportWithinRate: async () => {},
      acquireExportSlot: async () => ({ release: async () => {} }),
    },
    presence: createApiFixture<PresenceApi>({ publishProjectEvent: async () => {} }, "presence"),
    traces: {
      read: legacyReadAnswering(async (_query, _protections, options) => {
        filters.push(options?.filterWhere);
        return { groups: [], totalHits: 1, traceChecks: {} };
      }),
    },
  });
  const download = await app.downloadTraceExport({
    request: {
      projectId: PROJECT_ID,
      mode: "summary",
      format: "csv",
      startDate: TIME_RANGE.from,
      endDate: TIME_RANGE.to,
      filters: {},
      ...(traceIds ? { traceIds } : {}),
    },
    userId: "user-1",
    authorization: ownProof({ projectId: PROJECT_ID }),
  });
  for await (const _bytes of download.stream) {
    // Reads every batch.
  }
  return filters;
}

describe("TraceModule hidden origins", () => {
  describe("given a regular project", () => {
    /** @scenario "The list leaves out Langy's turns by default" */
    it("leaves Langy's turns out of the list filter and the facet counts", async () => {
      const harnessed = harness({ isPersonal: false });

      await expect(hiddenOriginsOf(harnessed.app)).resolves.toEqual([LANGY_TRACE_ORIGIN]);
      expect((await statusFacetFilter(harnessed))?.params[HIDDEN_ORIGINS_PARAM]).toEqual([
        LANGY_TRACE_ORIGIN,
      ]);
      expect(harnessed.findById).toHaveBeenCalledWith(PROJECT_ID);
    });
  });

  describe("given an export of selected traces", () => {
    /** @scenario "An export of selected traces checks only those for a hidden origin" */
    it("looks the hidden origins up among the selected traces in every read", async () => {
      const filters = await exportFilters({ traceIds: ["trace-1", "trace-2"] });

      expect(filters).toHaveLength(2);
      for (const filter of filters) {
        expect(filter?.params[HIDDEN_ORIGINS_PARAM]).toEqual([LANGY_TRACE_ORIGIN]);
        expect(filter?.params[HIDDEN_ORIGINS_TRACE_IDS_PARAM]).toEqual(["trace-1", "trace-2"]);
      }
    });

    it("looks them up in the whole window when no trace is selected", async () => {
      const [filter] = await exportFilters({});

      expect(filter?.params[HIDDEN_ORIGINS_PARAM]).toEqual([LANGY_TRACE_ORIGIN]);
      expect(filter?.params).not.toHaveProperty(HIDDEN_ORIGINS_TRACE_IDS_PARAM);
    });
  });

  describe("given a project that no longer resolves", () => {
    it("keeps Langy's turns out", async () => {
      const { app } = harness({ isPersonal: null });

      await expect(hiddenOriginsOf(app)).resolves.toEqual([LANGY_TRACE_ORIGIN]);
    });
  });

  describe("given the person's own personal project", () => {
    /** @scenario "A personal project shows Langy's turns" */
    it("hides no origin from the list filter or the facet counts", async () => {
      const harnessed = harness({ isPersonal: true });

      await expect(hiddenOriginsOf(harnessed.app)).resolves.toBeUndefined();
      expect((await statusFacetFilter(harnessed))?.params[HIDDEN_ORIGINS_PARAM]).toBeUndefined();
    });
  });
});
