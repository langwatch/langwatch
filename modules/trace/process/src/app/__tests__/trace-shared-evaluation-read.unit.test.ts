/**
 * The trace read an evaluation makes, through the real `TraceModule` and its copies.
 * @see modules/trace/specs/trace-recent-read.feature
 */
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { ownProof } from "../../__tests__/support/authorization-proofs.fixture.ts";
import { startedTraceSummary } from "../../__tests__/support/trace-summary.fixture.ts";
import { TraceRecentReadService } from "../../features/read/services/trace-recent-read.service.ts";
import type { TraceLegacyRead } from "../../services/trace-viewer.service.ts";
import { createTraceAppHarness } from "./support/trace-app.harness.ts";
import { createTraceTestRequestBounds } from "./trace-bounds.fixture.ts";

const TRACE_ID = "trace-1";
const UPDATED_AT = 1_700_000_000_000;
const protections = { canSeeCosts: true, canSeeCapturedInput: true, canSeeCapturedOutput: true };

/** Every project holds a trace with the same id and version, whose input names its project. */
function setup() {
  const getTracesWithSpans = vi.fn<TraceLegacyRead["getTracesWithSpans"]>(
    async ({ projectId, opts }) => [
      {
        trace_id: TRACE_ID,
        project_id: projectId,
        metadata: { "langwatch.origin": "application" },
        timestamps: { started_at: UPDATED_AT, inserted_at: UPDATED_AT, updated_at: UPDATED_AT },
        input: { value: `${opts?.withEditOverlay ? "edited" : "stored"} in ${projectId}` },
        spans: [
          {
            type: "span",
            span_id: "span-1",
            trace_id: TRACE_ID,
            timestamps: { started_at: UPDATED_AT, finished_at: UPDATED_AT },
          },
        ],
      } as Trace,
    ],
  );
  const summary = startedTraceSummary({ traceId: TRACE_ID, spanCount: 1, updatedAt: UPDATED_AT });
  const app = createTraceAppHarness({
    authorizeRead: async ({ projectId }) => ownProof({ projectId }),
    projects: createApiFixture<ProjectApi>({ getOrganizationId: async () => "org-1" }, "projects"),
    requestBounds: createTraceTestRequestBounds("free"),
    traces: {
      read: createApiFixture<TraceLegacyRead>({ getTracesWithSpans }, "read"),
      recent: TraceRecentReadService.create({
        summaries: { findCachedSummary: async () => [summary] },
        removals: { findRows: async () => [] },
      }),
    },
  });
  const ask = async ({
    projectId = "project-1",
    ...how
  }: { projectId?: string; allowsRecentCopy?: boolean; withEditOverlay?: boolean } = {}) => {
    const [trace] = await app.readTracesWithSpans({
      projectId,
      traceIds: [TRACE_ID],
      protections,
      allowsRecentCopy: true,
      ...how,
    });
    return trace?.input?.value;
  };
  return { ask, getTracesWithSpans };
}

describe("TraceModule.readTracesWithSpans", () => {
  describe("given two evaluations of one trace", () => {
    /** @scenario "The trace read of an evaluation uses the copies" */
    it("reads the store once when both allow a recent copy", async () => {
      const { ask, getTracesWithSpans } = setup();

      await expect(ask()).resolves.toBe("stored in project-1");
      await expect(ask()).resolves.toBe("stored in project-1");

      expect(getTracesWithSpans).toHaveBeenCalledTimes(1);
    });

    /** @scenario "The trace read of an evaluation uses the copies" */
    it("reads for a reader of the edited view, and for one who allows no copy", async () => {
      const { ask, getTracesWithSpans } = setup();
      await ask();

      await expect(ask({ withEditOverlay: true })).resolves.toBe("edited in project-1");
      await expect(ask({ allowsRecentCopy: false })).resolves.toBe("stored in project-1");

      expect(getTracesWithSpans).toHaveBeenCalledTimes(3);
    });

    it("reads again after a read that answered a value's preview", async () => {
      const { ask, getTracesWithSpans } = setup();
      const whole = getTracesWithSpans.getMockImplementation()!;
      getTracesWithSpans.mockImplementationOnce(async (input) => {
        input.opts?.onPreviewKept?.();
        return whole(input);
      });

      await ask();
      await ask();

      expect(getTracesWithSpans).toHaveBeenCalledTimes(2);
    });
  });

  describe("given two projects that hold the same trace id", () => {
    /** @scenario "Two projects with the same trace id each get their own trace" */
    it("answers each its own trace, read together or from a copy", async () => {
      const { ask, getTracesWithSpans } = setup();
      const both = () =>
        Promise.all([ask({ projectId: "project-1" }), ask({ projectId: "project-2" })]);

      await expect(both()).resolves.toEqual(["stored in project-1", "stored in project-2"]);
      await expect(both()).resolves.toEqual(["stored in project-1", "stored in project-2"]);

      expect(getTracesWithSpans).toHaveBeenCalledTimes(2);
    });
  });
});
