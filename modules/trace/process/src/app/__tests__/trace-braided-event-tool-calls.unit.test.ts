/**
 * The timeline of a braided trace where a project hides tool calls: each event reads under its own
 * project's policy, and only the events' owners are audited.
 * Spec: modules/trace/specs/braided-spans.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { DerivedTraceEvent, Protections } from "@langwatch/trace-contract";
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

function timelineOf({
  events,
  hidingProject = READER,
}: {
  events: DerivedTraceEvent[];
  /** The one project whose protections hide tool calls from the viewer. */
  hidingProject?: string;
}) {
  const recordBraidedSpansView = vi.fn<AuthzApi["recordBraidedSpansView"]>(async () => undefined);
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
      spans: createApiFixture<TracesSpanReader>({ getTraceEventsByTraceId }, "spans"),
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
  return { read, recordBraidedSpansView, authorization };
}

describe("the timeline of a braided trace, for a reader who cannot see tool calls", () => {
  describe("when an event comes from an owner's span", () => {
    /** @scenario "The timeline hides events under each project's own tools restriction" */
    it("records one entry, naming only the owner whose event is shown", async () => {
      const { read, recordBraidedSpansView, authorization } = timelineOf({
        events: [...readerEvents, ownerEvent],
      });

      const events = await read();

      expect(events.map((event) => event.attributes.message)).toEqual([
        "[REDACTED] (visible to Admins)",
        "[REDACTED] (visible to Admins)",
        "answered",
      ]);
      expect(recordBraidedSpansView).toHaveBeenCalledTimes(1);
      expect(recordBraidedSpansView).toHaveBeenCalledWith({
        actor: authorization.actor,
        readerProjectId: READER,
        ownerProjectIds: [OWNER],
      });
    });
  });

  describe("when every event is the reader's own", () => {
    /** @scenario "The timeline hides events under each project's own tools restriction" */
    it("records nothing, though the trace holds an owner's spans", async () => {
      const { read, recordBraidedSpansView } = timelineOf({ events: readerEvents });

      const events = await read();

      expect(events[0]?.attributes.message).toBe("[REDACTED] (visible to Admins)");
      expect(recordBraidedSpansView).not.toHaveBeenCalled();
    });
  });

  describe("when the trace has no events", () => {
    it("answers none", async () => {
      expect(await timelineOf({ events: [] }).read()).toEqual([]);
    });
  });
});

describe("the timeline of a braided trace whose owner hides tool calls", () => {
  describe("when the owner's span and the reader's own span share an id", () => {
    /** @scenario "The timeline hides events under each project's own tools restriction" */
    it("hides the owner's event and shows the reader's", async () => {
      const { read } = timelineOf({
        hidingProject: OWNER,
        events: [
          { spanId: "shared", timestamp: 1, name: "log", attributes: { message: "asked" } },
          { ...ownerEvent, spanId: "shared", attributes: { message: "acct 4471" } },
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
