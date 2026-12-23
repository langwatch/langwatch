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
  type OwnedSpan,
  type Protections,
  RESERVED_INPUT_MEDIA_REFS,
  type SpanTreeNode,
  type TraceApi,
  TraceWithheldOverPlanError,
} from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { ownProof } from "../../../../__tests__/support/authorization-proofs.fixture.ts";
import { createInitState } from "../../../../eventing/__tests__/trace-summary-test.fixtures.ts";
import { MAX_DERIVATION_SPANS } from "../../../../repositories/span-storage.repository.ts";
import { traceReadMapperPorts } from "../../../../rules/trace-read-mapper-ports.rules.ts";
import { MemoryNullTraceBraidReadsRepository } from "../../../braid/repositories/memory/memory.null-trace-braid-reads.repository.ts";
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

const treeNodes = [
  treeNode({ spanId: "reader-span", cost: 0.5 }),
  treeNode({ spanId: "owner-span", cost: 0.25, ownerProjectId: OWNER }),
];

const QUESTION = "How long do refunds take?";
const ANSWER = "Refunds take five days.";
const STORED_IMAGE = JSON.stringify([{ kind: "image", url: "/api/files/project/image-1" }]);

function step(
  fields: Pick<OwnedSpan, "input" | "output" | "ownerProjectId"> & { type?: "llm" | "tool" },
): OwnedSpan {
  return {
    span_id: "step-1",
    trace_id: "trace-1",
    type: "llm",
    timestamps: { started_at: 1_000, finished_at: 1_010 },
    ...fields,
  };
}

const chatStep = step({
  input: { type: "chat_messages", value: [{ role: "user", content: QUESTION }] },
  output: { type: "chat_messages", value: [{ role: "assistant", content: ANSWER }] },
});

function summaryOf({ output = ANSWER }: { output?: string }) {
  return {
    ...createInitState(),
    tenantId: READER,
    traceId: "trace-1",
    occurredAt: 1_000,
    computedInput: QUESTION,
    computedOutput: output,
    attributes: { [RESERVED_INPUT_MEDIA_REFS]: STORED_IMAGE },
  };
}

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
    readTraceSummary: vi.fn<TraceApi["readTraceSummary"]>(async () => summaryOf({})),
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
  return { reads, service, view };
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

  describe("when a reader opens a trace that may hold a tool call", () => {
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

    /** @scenario "An event keeps only the attributes that carry no content" */
    it.each([
      ["hides", false, "[REDACTED] (visible to Admins)"],
      ["shows a tools viewer", true, "acct 4471"],
    ])("%s every span's event without reading the spans", async (_does, canSee, message) => {
      const { reads, service, view } = drawer({ reader: withTools(canSee) });
      reads.readTraceEvents.mockResolvedValueOnce([
        { spanId: "tool-span", timestamp: 1, name: "log", attributes: { message: "acct 4471" } },
        { spanId: "llm-span", timestamp: 2, name: "log", attributes: { message: "acct 4471" } },
      ]);

      const events = await service.traceEvents(view);

      expect(events.map((event) => event.attributes.message)).toEqual([message, message]);
      expect(reads.readSpans).not.toHaveBeenCalled();
      expect(reads.readSpanSummaries).not.toHaveBeenCalled();
    });

    const PLACEHOLDER = "[REDACTED] (visible to Admins)";

    /** @scenario "An opened trace shows its input and output where one of its steps still shows the same text" */
    it("shows an outsider the header's question and answer a chat step shows, from one read", async () => {
      const { reads, service, view } = drawer({ reader: withTools(false) });
      reads.readSpans.mockResolvedValueOnce([chatStep]);

      const header = await service.header(view);

      expect(header).toMatchObject({
        input: QUESTION,
        output: ANSWER,
        inputRedacted: false,
        outputRedacted: false,
      });
      expect(reads.readSpans).toHaveBeenCalledTimes(1);
    });

    /** @scenario "An opened trace shows its input and output where one of its steps still shows the same text" */
    it("leaves out the image sent with a question it shows", async () => {
      const { reads, service, view } = drawer({ reader: withTools(false) });
      reads.readSpans.mockResolvedValueOnce([chatStep]);

      const header = await service.header(view);

      expect(header.input).toBe(QUESTION);
      expect(header.attributes).not.toHaveProperty([RESERVED_INPUT_MEDIA_REFS]);
    });

    /** @scenario "An opened trace's text that none of its steps shows stays hidden" */
    it.each<[string, string, OwnedSpan[]]>([
      [
        "only a tool returned",
        "acct 4471",
        [chatStep, step({ type: "tool", output: { type: "text", value: "acct 4471" } })],
      ],
      [
        "only another project's step shows",
        "acct 4471",
        [chatStep, step({ output: { type: "text", value: "acct 4471" }, ownerProjectId: OWNER })],
      ],
      ["is a bare number", "4471", [chatStep, step({ output: { type: "text", value: "4471" } })]],
      [
        "is JSON",
        '{"account":"4471"}',
        [chatStep, step({ output: { type: "json", value: { account: "4471" } } })],
      ],
    ])("hides an answer that %s and still shows the question", async (_why, output, spans) => {
      const { reads, service, view } = drawer({ reader: withTools(false) });
      reads.readTraceSummary.mockResolvedValueOnce(summaryOf({ output }));
      reads.readSpans.mockResolvedValueOnce(spans);

      const header = await service.header(view);

      expect(header).toMatchObject({
        input: QUESTION,
        output: PLACEHOLDER,
        outputRedacted: true,
        outputVisibleTo: "Admins",
      });
    });

    /** @scenario "An opened trace's text that none of its steps shows stays hidden" */
    it("hides both when the spans cannot be read or may be cut short", async () => {
      const { reads, service, view } = drawer({ reader: withTools(false) });
      reads.readSpans
        .mockRejectedValueOnce(new Error("store unavailable"))
        .mockResolvedValueOnce(Array.from({ length: MAX_DERIVATION_SPANS }, () => chatStep));

      const unread = await service.header(view);
      const cutShort = await service.header(view);

      for (const header of [unread, cutShort]) {
        expect(header).toMatchObject({ input: PLACEHOLDER, output: PLACEHOLDER });
      }
    });

    /** @scenario "An opened trace keeps a hidden input or output category hidden" */
    it("shows the answer alone to an outsider the input is hidden from as well", async () => {
      const { reads, service, view } = drawer({
        reader: { ...withTools(false), canSeeCapturedInput: false },
      });
      reads.readSpans.mockResolvedValueOnce([chatStep]);

      const header = await service.header(view);

      expect(header).toMatchObject({ input: null, inputRedacted: true, output: ANSWER });
    });

    /** @scenario "Opening a trace reads no spans for a viewer who can see tool calls" */
    it.each<[string, Protections]>([
      ["a tools viewer", withTools(true)],
      ["anyone on a project without a rule", { ...readerSees, canSeeCapturedOutput: true }],
    ])("shows %s the header as captured without reading the spans", async (_who, reader) => {
      const { reads, service, view } = drawer({ reader });

      const header = await service.header(view);

      expect(header).toMatchObject({
        input: QUESTION,
        output: ANSWER,
        inputRedacted: false,
        outputRedacted: false,
        attributes: { [RESERVED_INPUT_MEDIA_REFS]: STORED_IMAGE },
      });
      expect(reads.readSpans).not.toHaveBeenCalled();
    });

    const failedSpan = {
      span_id: "llm-span",
      trace_id: "trace-1",
      type: "llm" as const,
      timestamps: { started_at: 1, finished_at: 2 },
      error: { has_error: true as const, message: "timed out", stacktrace: [] },
    };

    /** @scenario "A failed span's error text is hidden whatever its type" */
    it.each([
      ["hides", false, "[REDACTED] (visible to Admins)"],
      ["shows a tools viewer", true, "timed out"],
    ])("%s a span's error text on a page and in the full read", async (_does, canSee, message) => {
      const { reads, service, view } = drawer({ reader: withTools(canSee) });
      reads.readSpansPage.mockResolvedValueOnce({ spans: [failedSpan], total: 1 });
      reads.readSpans.mockResolvedValueOnce([failedSpan]);

      const page = await service.spansPage({ ...view, limit: 1, offset: 0 });
      const [full] = await service.spansFull(view);

      expect(page.spans[0]?.error?.message).toBe(message);
      expect(full?.error?.message).toBe(message);
    });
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
