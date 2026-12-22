/**
 * The timeline of a braided trace where a project hides tool calls: the span rows read to tell
 * which events are a tool call's are never shown, so only the events' owners are audited.
 * Spec: modules/trace/specs/braided-spans.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { DerivedTraceEvent, Protections, SpanSummaryRow } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { braidedProof } from "../../__tests__/support/authorization-proofs.fixture.ts";
import { openProtections } from "../../repositories/clickhouse/__tests__/open-protections.ts";
import type { TraceViewerProtectionService } from "../../services/trace-viewer-protection.service.ts";
import type { TraceAppDependencies, TracesSpanReader } from "../trace.app.ts";
import {
  braidPlansOf,
  braidSettingsOf,
  createTraceAppHarness,
} from "./support/trace-app.harness.ts";

const READER = "proj_orchestrator";
const OWNER = "proj_specialists";
/** Braided in too, but none of its spans holds an event. */
const SILENT_OWNER = "proj_billing";

const visible = { canSee: true, restrictVisibleTo: null };
const toolsHidden: Protections = {
  ...openProtections,
  contentCategories: {
    input: visible,
    output: visible,
    system: visible,
    tools: { canSee: false, restrictVisibleTo: "Admins" },
  },
};

function spanRow(row: Pick<SpanSummaryRow, "spanId" | "spanType" | "ownerProjectId">) {
  return {
    parentSpanId: null,
    spanName: "step",
    durationMs: 1,
    statusCode: null,
    toolName: null,
    requestId: null,
    querySource: null,
    toolUseId: null,
    model: null,
    cost: null,
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheCreationTokens: null,
    startTimeMs: 0,
    updatedAtMs: 0,
    ...row,
  };
}

const readerEvents: DerivedTraceEvent[] = [
  { spanId: "reader-tool", timestamp: 1, name: "log", attributes: { message: "acct 4471" } },
  { spanId: "reader-llm", timestamp: 2, name: "log", attributes: { message: "asked" } },
];
const ownerEvent: DerivedTraceEvent = {
  spanId: "owner-llm",
  timestamp: 3,
  name: "log",
  attributes: { message: "answered" },
  ownerProjectId: OWNER,
};

const storedRows: SpanSummaryRow[] = [
  spanRow({ spanId: "reader-tool", spanType: "tool" }),
  spanRow({ spanId: "reader-llm", spanType: "llm" }),
  spanRow({ spanId: "owner-llm", spanType: "llm", ownerProjectId: OWNER }),
  spanRow({ spanId: "silent-tool", spanType: "tool", ownerProjectId: SILENT_OWNER }),
];

function timelineOf({
  events,
  rows = storedRows,
  hidingProject = READER,
}: {
  events: DerivedTraceEvent[];
  rows?: SpanSummaryRow[];
  /** The one project whose protections hide tool calls from the viewer. */
  hidingProject?: string;
}) {
  const recordBraidedSpansView = vi.fn<AuthzApi["recordBraidedSpansView"]>(async () => undefined);
  const getSpanSummaryByTraceId = vi.fn<TracesSpanReader["getSpanSummaryByTraceId"]>(
    async () => rows,
  );
  const getTraceEventsByTraceId = vi.fn<TracesSpanReader["getTraceEventsByTraceId"]>(
    async () => events,
  );
  const app = createTraceAppHarness({
    protections: createApiFixture<TraceViewerProtectionService>(
      {
        resolve: async ({ projectId }) =>
          projectId === hidingProject ? toolsHidden : openProtections,
      },
      "protections",
    ),
    braidPlans: braidPlansOf("ENTERPRISE"),
    braidSettings: braidSettingsOf(true),
    braidDirectory: {
      authz: createApiFixture<AuthzApi>({ recordBraidedSpansView }, "braidAuthz"),
      projects: createApiFixture<ProjectApi>(
        { findSummaryById: async () => ({ name: "Specialists", slug: "specialists" }) },
        "braidProjects",
      ),
    },
    traces: {
      summary: createApiFixture<TraceAppDependencies["traces"]["summary"]>(
        { getTraceAuthorization: async ({ authorization }) => authorization },
        "summary",
      ),
      spans: createApiFixture<TracesSpanReader>(
        { getSpanSummaryByTraceId, getTraceEventsByTraceId },
        "spans",
      ),
    },
  });
  const authorization = braidedProof({
    projectId: READER,
    braids: [{ owner: OWNER }, { owner: SILENT_OWNER }],
  });
  const read = () =>
    app.readTraceEventsForViewer({
      projectId: READER,
      authorization,
      traceId: "trace-1",
      viewerUserId: "sam",
    });
  return {
    read,
    recordBraidedSpansView,
    getSpanSummaryByTraceId,
    getTraceEventsByTraceId,
    authorization,
  };
}

describe("the timeline of a braided trace, for a reader who cannot see tool calls", () => {
  describe("when an event comes from an owner's span", () => {
    /** @scenario "A read made only to hide tool calls records no view" */
    it("records one entry, naming only the owner whose event is shown", async () => {
      const { read, recordBraidedSpansView, authorization } = timelineOf({
        events: [...readerEvents, ownerEvent],
      });

      const events = await read();

      expect(events.map((event) => event.attributes.message)).toEqual([
        "[REDACTED] (visible to Admins)",
        "asked",
        "answered",
      ]);
      expect(recordBraidedSpansView).toHaveBeenCalledTimes(1);
      expect(recordBraidedSpansView).toHaveBeenCalledWith({
        actor: authorization.actor,
        readerProjectId: READER,
        ownerProjectIds: [OWNER],
      });
    });

    it("reads the span rows under the same proof and view as the events", async () => {
      const { read, getSpanSummaryByTraceId, getTraceEventsByTraceId } = timelineOf({
        events: [...readerEvents, ownerEvent],
      });

      await read();

      expect(getSpanSummaryByTraceId).toHaveBeenCalledTimes(1);
      const [rowsRead] = getSpanSummaryByTraceId.mock.calls[0]!;
      const [eventsRead] = getTraceEventsByTraceId.mock.calls[0]!;
      expect(rowsRead).toMatchObject({ traceId: "trace-1", reads: "spans" });
      expect(rowsRead.authorization).toBe(eventsRead.authorization);
    });
  });

  describe("when every event is the reader's own", () => {
    /** @scenario "A read made only to hide tool calls records no view" */
    it("records nothing, though the trace holds an owner's spans", async () => {
      const { read, recordBraidedSpansView } = timelineOf({ events: readerEvents });

      const events = await read();

      expect(events[0]?.attributes.message).toBe("[REDACTED] (visible to Admins)");
      expect(recordBraidedSpansView).not.toHaveBeenCalled();
    });
  });

  describe("when the span rows cannot be read", () => {
    /** @scenario "A span id two projects share counts as a tool call when either span is one" */
    it("refuses the timeline rather than show its events", async () => {
      const { read, getSpanSummaryByTraceId } = timelineOf({ events: readerEvents });
      getSpanSummaryByTraceId.mockRejectedValueOnce(new Error("span store unreachable"));

      await expect(read()).rejects.toThrow("span store unreachable");
    });
  });

  describe("when the trace has no events", () => {
    it("answers none without reading the span rows", async () => {
      const { read, getSpanSummaryByTraceId } = timelineOf({ events: [] });

      expect(await read()).toEqual([]);
      expect(getSpanSummaryByTraceId).not.toHaveBeenCalled();
    });
  });
});

describe("the timeline of a braided trace whose owner hides tool calls", () => {
  describe("when the owner's tool span and the reader's own span share an id", () => {
    /** @scenario "A span id two projects share counts as a tool call when either span is one" */
    it("hides the owner's event and shows the reader's", async () => {
      const { read } = timelineOf({
        hidingProject: OWNER,
        events: [
          { spanId: "shared", timestamp: 1, name: "log", attributes: { message: "asked" } },
          { ...ownerEvent, spanId: "shared", attributes: { message: "acct 4471" } },
        ],
        rows: [
          spanRow({ spanId: "shared", spanType: "llm" }),
          spanRow({ spanId: "shared", spanType: "tool", ownerProjectId: OWNER }),
        ],
      });

      const events = await read();

      expect(events.map((event) => event.attributes.message)).toEqual([
        "asked",
        "[REDACTED] (visible to Admins)",
      ]);
    });
  });
});
