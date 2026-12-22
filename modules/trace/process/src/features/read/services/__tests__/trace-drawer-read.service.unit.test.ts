/**
 * @see modules/trace/specs/braided-spans.feature
 * The drawer's views of a braided trace (ADR-201 §5): each reads `spans`, and each braided item is
 * protected by its owner's protections, the reader's by theirs.
 */
import type { Authorization } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import {
  type Protections,
  type SpanSummaryRow,
  type SpanTreeNode,
  type TraceApi,
  TraceWithheldOverPlanError,
} from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import type { TracesSpanReader } from "#app/trace.app";

import { ownProof } from "../../../../__tests__/support/authorization-proofs.fixture.ts";
import { traceReadMapperPorts } from "../../../../rules/trace-read-mapper-ports.rules.ts";
import { MAX_DERIVATION_SPANS } from "../../../../rules/trace-span-read-limits.rules.ts";
import { MemoryNullTraceBraidReadsRepository } from "../../../braid/repositories/memory/memory.null-trace-braid-reads.repository.ts";
import {
  TraceBraidAuditedSpanReadService,
  type TraceSpanTreeReads,
} from "../../../braid/services/trace-braid-audited-span-read.service.ts";
import { TraceBraidDetailService } from "../trace-braid-detail.service.ts";
import { TraceBraidedTotalsService } from "../trace-braided-totals.service.ts";
import { TraceDrawerReadService } from "../trace-drawer-read.service.ts";

const READER = "project_orchestrator";
const OWNER = "project_specialists";
const readerSees: Protections = {
  canSeeCapturedInput: true,
  canSeeCosts: true,
  hiddenAttributes: [],
};
const ownerHides: Protections = {
  canSeeCapturedInput: false,
  canSeeCosts: false,
  hiddenAttributes: [{ pattern: "*", visibleTo: "members of this project" }],
};

function treeNode(node: Pick<SpanTreeNode, "spanId" | "cost" | "ownerProjectId">): SpanTreeNode {
  return {
    parentSpanId: null,
    name: "step",
    type: "llm",
    startTimeMs: 0,
    endTimeMs: 1,
    durationMs: 1,
    status: "ok",
    model: null,
    ...node,
  };
}

function summaryRow(row: Pick<SpanSummaryRow, "spanId" | "spanType">): SpanSummaryRow {
  return {
    parentSpanId: null,
    spanName: "step",
    durationMs: 1,
    statusCode: 1,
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

const treeNodes = [
  treeNode({ spanId: "reader-span", cost: 0.5 }),
  treeNode({ spanId: "owner-span", cost: 0.25, ownerProjectId: OWNER }),
];

function drawer({ reader = readerSees, owner = ownerHides } = {}) {
  const reads = {
    authorizationForTrace: vi.fn(
      async ({ authorization }: { authorization: Authorization }) => authorization,
    ),
    assertTraceNotWithheld: vi.fn<TraceApi["assertTraceNotWithheld"]>(async () => undefined),
    resolveViewerProtections: vi.fn<TraceApi["resolveViewerProtections"]>(async ({ projectId }) =>
      projectId === OWNER ? owner : reader,
    ),
    readSpanTreePage: vi.fn<TraceApi["readSpanTreePage"]>(async () => ({
      nodes: treeNodes,
      nextCursor: null,
    })),
    readSpanTreeDelta: vi.fn<TraceApi["readSpanTreeDelta"]>(async () => treeNodes),
    readSpans: vi.fn<TraceApi["readSpans"]>(async () => []),
    enrichSpansFromCodingAgentLogs: vi.fn<TraceApi["enrichSpansFromCodingAgentLogs"]>(
      async ({ spans }) => spans,
    ),
    readSpansPage: vi.fn<TraceApi["readSpansPage"]>(async () => ({ spans: [], total: 0 })),
    readSpanSummaries: vi.fn<TraceApi["readSpanSummaries"]>(async () => []),
    readLangwatchSignals: vi.fn<TraceApi["readLangwatchSignals"]>(async () => [
      { spanId: "reader-span", signals: ["genai"] },
      { spanId: "owner-span", signals: ["rag"], ownerProjectId: OWNER },
    ]),
    readTraceEvents: vi.fn<TraceApi["readTraceEvents"]>(async () => [
      { spanId: "reader-span", timestamp: 1, name: "step", attributes: { said: "hello" } },
      {
        spanId: "owner-span",
        timestamp: 2,
        name: "step",
        attributes: { said: "secret" },
        ownerProjectId: OWNER,
      },
    ]),
    readSpanResources: vi.fn<TraceApi["readSpanResources"]>(async () => [
      {
        spanId: "owner-span",
        parentSpanId: null,
        startTimeMs: 0,
        resourceAttributes: { "service.name": "owner-service" },
        scopeName: "test",
        scopeVersion: null,
        ownerProjectId: OWNER,
      },
      {
        spanId: "reader-span",
        parentSpanId: null,
        startTimeMs: 1,
        resourceAttributes: { "service.name": "reader-service" },
        scopeName: "test",
        scopeVersion: null,
      },
    ]),
  };
  const storedSpanRows = vi.fn<TracesSpanReader["getSpanSummaryByTraceId"]>(async () => []);
  const braids = TraceBraidDetailService.create({
    directory: {
      authz: createApiFixture<AuthzApi>({}, "authz"),
      projects: createApiFixture<ProjectApi>(
        { findSummaryById: async () => ({ name: "Specialists", slug: "specialists" }) },
        "projects",
      ),
    },
  });
  const service = TraceDrawerReadService.create({
    toolCalls: TraceBraidAuditedSpanReadService.create({
      spans: createApiFixture<TracesSpanReader>(
        { getSpanSummaryByTraceId: storedSpanRows },
        "spans",
      ),
      tree: createApiFixture<TraceSpanTreeReads>({}, "tree"),
      braids: MemoryNullTraceBraidReadsRepository.create(),
      audit: braids,
    }),
    reads: createApiFixture<Parameters<typeof TraceDrawerReadService.create>[0]["reads"]>(
      reads,
      "reads",
    ),
    braids,
    totals: TraceBraidedTotalsService.create({
      reads: MemoryNullTraceBraidReadsRepository.create(),
      prices: { estimateCost: () => 0 },
    }),
    mappers: traceReadMapperPorts,
  });
  const view = {
    projectId: READER,
    authorization: ownProof({ projectId: READER }),
    traceId: "trace-1",
    viewerUserId: "user_ana",
  };
  return { reads, storedSpanRows, service, view };
}

describe("the drawer's views of a braided trace", () => {
  describe("when the timeline shows a braided span's events", () => {
    /** @scenario "Every view of the trace shows the same braided spans" */
    it("reads spans and hides the owner's event content under the owner's policy only", async () => {
      const { reads, service, view } = drawer();

      const events = await service.traceEvents(view);

      expect(reads.readTraceEvents).toHaveBeenCalledWith(
        expect.objectContaining({ reads: "spans" }),
      );
      expect(events.map((event) => [event.spanId, event.attributes.said])).toEqual([
        ["reader-span", "hello"],
        ["owner-span", "[REDACTED]"],
      ]);
    });
  });

  describe("when a reader who cannot see tool calls opens the timeline of a tool span", () => {
    const visible = { canSee: true, restrictVisibleTo: null };
    const withTools = (canSee: boolean): Protections => ({
      ...readerSees,
      canSeeCapturedOutput: true,
      contentCategories: {
        input: visible,
        output: visible,
        system: visible,
        tools: { canSee, restrictVisibleTo: "Admins" },
      },
    });

    /** @scenario "Every event of a tool span hides its content" */
    it("hides an ordinary event on the tool span and keeps another span's", async () => {
      const { reads, storedSpanRows, service, view } = drawer({ reader: withTools(false) });
      reads.readTraceEvents.mockResolvedValueOnce([
        { spanId: "tool-span", timestamp: 1, name: "log", attributes: { message: "acct 4471" } },
        { spanId: "llm-span", timestamp: 2, name: "log", attributes: { message: "asked" } },
      ]);
      storedSpanRows.mockResolvedValueOnce([
        summaryRow({ spanId: "tool-span", spanType: "tool" }),
        summaryRow({ spanId: "llm-span", spanType: "llm" }),
      ]);

      const events = await service.traceEvents(view);

      expect(events.map((event) => event.attributes.message)).toEqual([
        "[REDACTED] (visible to Admins)",
        "asked",
      ]);
    });

    /** @scenario "An event whose span was not read counts as a tool call's" */
    it("hides an event whose span is not among the rows read", async () => {
      const { reads, storedSpanRows, service, view } = drawer({ reader: withTools(false) });
      reads.readTraceEvents.mockResolvedValueOnce([
        { spanId: "beyond-limit", timestamp: 1, name: "log", attributes: { message: "acct 4471" } },
        { spanId: "llm-span", timestamp: 2, name: "log", attributes: { message: "asked" } },
      ]);
      storedSpanRows.mockResolvedValueOnce([summaryRow({ spanId: "llm-span", spanType: "llm" })]);

      const events = await service.traceEvents(view);

      expect(events.map((event) => event.attributes.message)).toEqual([
        "[REDACTED] (visible to Admins)",
        "asked",
      ]);
    });

    /** @scenario "Every event of a tool span hides its content" */
    it("shows a reader who can see tool calls the event without reading the span types", async () => {
      const { reads, storedSpanRows, service, view } = drawer({ reader: withTools(true) });
      reads.readTraceEvents.mockResolvedValueOnce([
        { spanId: "tool-span", timestamp: 1, name: "log", attributes: { message: "acct 4471" } },
      ]);

      const events = await service.traceEvents(view);

      expect(events[0]?.attributes.message).toBe("acct 4471");
      expect(storedSpanRows).not.toHaveBeenCalled();
    });

    /** @scenario "A tool's error repeated by the spans above it is hidden" */
    it.each([
      [
        "hides a span's error on a page that is not the whole trace",
        2,
        "[REDACTED] (visible to Admins)",
      ],
      ["keeps a span's error when the page is the whole trace, with no tool call", 1, "timed out"],
    ])("%s", async (_case, total, message) => {
      const { reads, service, view } = drawer({ reader: withTools(false) });
      reads.readSpansPage.mockResolvedValueOnce({
        spans: [
          {
            span_id: "llm-span",
            trace_id: "trace-1",
            type: "llm",
            timestamps: { started_at: 1, finished_at: 2 },
            error: { has_error: true, message: "timed out", stacktrace: [] },
          },
        ],
        total,
      });

      const page = await service.spansPage({ ...view, limit: 1, offset: 0 });

      expect(page.spans[0]?.error?.message).toBe(message);
    });

    /** @scenario "A tool's error repeated by the spans above it is hidden" */
    it.each([
      ["hides", "a full read", MAX_DERIVATION_SPANS, false, "[REDACTED] (visible to Admins)"],
      ["keeps", "a read below its limit", MAX_DERIVATION_SPANS - 1, false, "timed out"],
      ["shows a tools viewer", "a full read", MAX_DERIVATION_SPANS, true, "timed out"],
    ])(
      "%s the parent's error text when %s returned no tool span",
      async (_does, _read, count, canSeeToolCalls, message) => {
        const { reads, service, view } = drawer({ reader: withTools(canSeeToolCalls) });
        reads.readSpans.mockResolvedValueOnce(
          Array.from({ length: count }, (_, index) => ({
            span_id: `span-${index}`,
            trace_id: "trace-1",
            type: "span" as const,
            timestamps: { started_at: index, finished_at: index + 1 },
            error: { has_error: true as const, message: "timed out", stacktrace: [] },
          })),
        );

        const [parent] = await service.spansFull(view);

        expect(parent?.error?.message).toBe(message);
      },
    );
  });

  describe("when the span tree prices a braided span", () => {
    /** @scenario "A braided span's cost shows only to a viewer who may see costs on its owner" */
    it("hides the owner's span cost when the viewer may not see costs there", async () => {
      const { service, view } = drawer();

      const page = await service.spanTreePage({ ...view, limit: 50 });
      const delta = await service.spanTreeDelta({ ...view, sinceUpdatedAtMs: 0 });

      for (const nodes of [page.nodes, delta]) {
        expect(nodes.map((node) => [node.spanId, node.cost])).toEqual([
          ["reader-span", 0.5],
          ["owner-span", null],
        ]);
      }
    });

    it("shows the owner's span cost by the owner's standing, not the reader's", async () => {
      const { service, view } = drawer({
        reader: { ...readerSees, canSeeCosts: false },
        owner: { ...ownerHides, canSeeCosts: true },
      });

      const page = await service.spanTreePage({ ...view, limit: 50 });

      expect(page.nodes.map((node) => [node.spanId, node.cost])).toEqual([
        ["reader-span", null],
        ["owner-span", 0.25],
      ]);
    });

    it("prices the tree in full and gates each span afterwards", async () => {
      const { reads, service, view } = drawer();

      await service.spanTreePage({ ...view, limit: 50 });

      expect(reads.readSpanTreePage).toHaveBeenCalledWith(
        expect.objectContaining({ canSeeCosts: true, traceId: "trace-1" }),
      );
    });
  });

  describe("when the resource pane shows a braided span", () => {
    it("takes the trace's resources from the reader's span and gates the owner's by its owner", async () => {
      const { reads, service, view } = drawer();

      const resources = await service.resources(view);

      expect(reads.readSpanResources).toHaveBeenCalledWith(
        expect.objectContaining({ reads: "spans" }),
      );
      expect(resources.rootSpanId).toBe("reader-span");
      expect(resources.resourceAttributes["service.name"]).toBe("reader-service");
      const owned = resources.spans.find((span) => span.ownerProjectId === OWNER);
      expect(owned?.resourceAttributes["service.name"]).not.toBe("owner-service");
    });
  });

  describe("when a view opens the trace", () => {
    it("reads under the proof narrowed to the trace's member", async () => {
      const { reads, service, view } = drawer();
      const narrowed = ownProof({ projectId: "project_member" });
      reads.authorizationForTrace.mockResolvedValueOnce(narrowed);

      await service.traceEvents({ ...view, tenantId: "project_member" });

      expect(reads.authorizationForTrace).toHaveBeenCalledWith({
        authorization: view.authorization,
        traceId: "trace-1",
        tenantId: "project_member",
      });
      expect(reads.readTraceEvents).toHaveBeenCalledWith(
        expect.objectContaining({ authorization: narrowed }),
      );
    });

    /** @scenario "Opening a trace recorded after the cutoff answers a handled error" */
    it("refuses a withheld trace before any span is read", async () => {
      const { reads, service, view } = drawer();
      reads.assertTraceNotWithheld.mockRejectedValueOnce(
        new TraceWithheldOverPlanError({ traceId: "trace-1", members: 5, maxMembers: 2 }),
      );

      await expect(service.spanTree(view)).rejects.toMatchObject({
        code: "trace_withheld_over_plan",
      });
      expect(reads.readSpanSummaries).not.toHaveBeenCalled();
    });
  });

  describe("when the instrumentation badges are read", () => {
    /** @scenario "The instrumentation badges of a braided trace open the trace as the span tree does" */
    it("refuses a withheld trace before any signal is read", async () => {
      const { reads, service, view } = drawer();
      reads.assertTraceNotWithheld.mockRejectedValueOnce(
        new TraceWithheldOverPlanError({ traceId: "trace-1", members: 5, maxMembers: 2 }),
      );

      await expect(service.langwatchSignals(view)).rejects.toMatchObject({
        code: "trace_withheld_over_plan",
      });
      expect(reads.readLangwatchSignals).not.toHaveBeenCalled();
    });

    /** @scenario "The instrumentation badges of a braided trace open the trace as the span tree does" */
    it("names the owner of each braided span's badges", async () => {
      const { service, view } = drawer();

      await expect(service.langwatchSignals(view)).resolves.toEqual([
        { spanId: "reader-span", signals: ["genai"] },
        { spanId: "owner-span", signals: ["rag"], ownerProjectId: OWNER },
      ]);
    });
  });
});
