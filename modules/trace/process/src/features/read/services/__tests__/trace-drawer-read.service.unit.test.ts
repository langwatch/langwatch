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
  REDACTED_MARKER,
  RESERVED_INPUT_MEDIA_REFS,
  type SpanTreeNode,
  type TraceApi,
  TraceWithheldOverPlanError,
} from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { TraceCanonicalisationService } from "#features/derivation/services/trace-canonicalisation.service";

import { ownProof } from "../../../../__tests__/support/authorization-proofs.fixture.ts";
import { createInitState } from "../../../../eventing/__tests__/trace-summary-test.fixtures.ts";
import { MAX_DERIVATION_SPANS } from "../../../../repositories/span-storage.repository.ts";
import {
  MARKED_SETTINGS,
  ORDINARY_SETTINGS,
} from "../../../../rules/__tests__/trace-tool-step.fixtures.ts";
import { redactOutgoingContent } from "../../../../rules/trace-outgoing-content.rules.ts";
import { traceReadMapperPorts } from "../../../../rules/trace-read-mapper-ports.rules.ts";
import { MemoryNullTraceBraidReadsRepository } from "../../../braid/repositories/memory/memory.null-trace-braid-reads.repository.ts";
import type { TraceLogRecordReader } from "../../../claude-code/rules/claude-code-log-enrichment.rules.ts";
import {
  CLAUDE_CALL_ATTRIBUTES,
  claudeCallLogRows,
} from "../../../claude-code/services/__tests__/claude-code-log-rows.fixtures.ts";
import { ClaudeCodeLogEnrichmentService } from "../../../claude-code/services/claude-code-log-enrichment.service.ts";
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

function summaryOf({ input = QUESTION, output = ANSWER }: { input?: string; output?: string }) {
  return {
    ...createInitState(),
    tenantId: READER,
    traceId: "trace-1",
    occurredAt: 1_000,
    computedInput: input,
    computedOutput: output,
    attributes: { [RESERVED_INPUT_MEDIA_REFS]: STORED_IMAGE },
  };
}

const said = (content: string) => ({ role: "user", content });
/** One step's question and answer as an SDK in each supported format records them. */
const FORMATS: [format: string, input: OwnedSpan["input"], output: OwnedSpan["output"]][] = [
  ["plain text", { type: "text", value: QUESTION }, { type: "text", value: ANSWER }],
  [
    "OpenAI's messages and choices",
    { type: "json", value: { model: "gpt-5", messages: [said(QUESTION)] } },
    {
      type: "json",
      value: { choices: [{ index: 0, message: { role: "assistant", content: ANSWER } }] },
    },
  ],
  [
    "Anthropic's content blocks",
    {
      type: "json",
      value: { messages: [{ role: "user", content: [{ type: "text", text: QUESTION }] }] },
    },
    {
      type: "json",
      value: { type: "message", role: "assistant", content: [{ type: "text", text: ANSWER }] },
    },
  ],
  [
    "Gemini's parts",
    { type: "json", value: { contents: [{ role: "user", parts: [{ text: QUESTION }] }] } },
    {
      type: "json",
      value: { candidates: [{ content: { role: "model", parts: [{ text: ANSWER }] } }] },
    },
  ],
  [
    "Vercel AI's prompt and message parts",
    {
      type: "json",
      value: {
        system: "Be kind.",
        messages: [{ role: "user", content: [{ type: "text", text: QUESTION }] }],
      },
    },
    {
      type: "json",
      value: [{ role: "assistant", parts: [{ type: "text", text: ANSWER, state: "done" }] }],
    },
  ],
  [
    "LangChain, as the LangWatch callback records it",
    { type: "chat_messages", value: [{ role: "user", content: QUESTION }] },
    {
      type: "chat_messages",
      value: [{ role: "assistant", content: ANSWER, function_call: {} }],
    },
  ],
  [
    "OpenInference's printed request and wrapped messages",
    { type: "text", value: JSON.stringify({ messages: [said(QUESTION)] }) },
    { type: "json", value: [{ message: { role: "assistant", content: ANSWER } }] },
  ],
];

/** What the common SDKs record on a model step that was offered tools and ran none. */
const MODEL_STEP = {
  gen_ai: {
    operation: { name: "chat" },
    output: { type: "text" },
    request: { model: "gpt-5", tool_choice: "auto" },
    response: { finish_reasons: ["tool_calls"] },
    tool: { definitions: [{ type: "function", name: "lookup" }] },
  },
  ai: {
    operationId: "ai.generateText.doGenerate",
    prompt: { tools: [{ type: "function", name: "lookup" }], toolChoice: { type: "tool" } },
    telemetry: { functionId: "support-tool" },
  },
  llm: {
    tools: { 0: { tool: { json_schema: '{"name":"lookup"}' } } },
    request: { type: "chat", functions: { 0: { name: "lookup", parameters: "{}" } } },
    invocation_parameters: { tool_choice: { type: "function", function: { name: "lookup" } } },
  },
  langwatch: {
    params: { tools: [{ type: "function" }], tool_choice: "auto", parallel_tool_calls: true },
    langgraph: { langgraph_node: "tools" },
    gen_ai: { output: { tool_call_count: 1 } },
  },
  openinference: { span: { kind: "LLM" } },
  max_tool_calls: 3,
  "response.has_tool_call": "true",
  query_source: "repl_main_thread",
};

const SECRET = "balance 912.40 on account 4471";
/** Steps not typed as a tool whose tool data has the shape of a chat message. */
const FORGED_STEPS: [step: string, content: { [key: string]: unknown }][] = [
  ["a tool's input", { tool_input: said(SECRET) }],
  ["a tool's result", { tool_result: said(SECRET) }],
  ["an agent's steps", { intermediate_steps: [[{ tool: "lookup" }, said(SECRET)]] }],
  ["bare arguments", { name: "lookup", arguments: { messages: [said(SECRET)] } }],
];

/** Tool steps an agent wrote into its answer, in layouts beyond one label to a line. */
const STEP_LAYOUTS: [layout: string, text: string][] = [
  [
    "labels on lines of their own",
    "Action:\nlookup\nAction Input:\nacct 4471\nObservation:\nacct 4471",
  ],
  ["numbered labels", "Action 1: lookup\nAction Input 1: acct 4471\nObservation 1: acct 4471"],
  ["labels on one line", "Action: lookup Action Input: acct 4471"],
  ["no input", "Action: lookup\nObservation: acct 4471"],
];
/** Answers that use a step's label and hold no tool step. */
const LABELLED_ANSWERS = [
  "To do:\n- Action: call the customer",
  "Action 1: call the customer\nAction 2: email the invoice",
  "Weekly report\nObservation: response times rose by 5%.",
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
    readTraceSummary: vi.fn<TraceApi["readTraceSummary"]>(async () => summaryOf({})),
    readSpans: vi.fn<TraceApi["readSpans"]>(async () => []),
    readSpansWithTotal: vi.fn<TraceApi["readSpansWithTotal"]>(async () => ({
      spans: [],
      total: 0,
    })),
    enrichSpansFromCodingAgentLogs: vi.fn<TraceApi["enrichSpansFromCodingAgentLogs"]>(
      async ({ spans }) => spans,
    ),
    readSpansPage: vi.fn<TraceApi["readSpansPage"]>(async () => ({ spans: [], total: 0 })),
    readSpansSince: vi.fn<TraceApi["readSpansSince"]>(async () => []),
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
        "only a step that names its tool returned",
        "acct 4471",
        [
          chatStep,
          {
            ...step({ output: { type: "text", value: "acct 4471" } }),
            params: { tool_name: "lookup" },
          },
        ],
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

    describe.each(FORGED_STEPS)("and an untyped step holds %s", (_holds, content) => {
      /** @scenario "Tool data shaped like a chat message is hidden" */
      it.each([
        ["an object", { type: "json" as const, value: content }],
        ["text", { type: "text" as const, value: JSON.stringify(content) }],
      ])("hides it as %s on the step and as the trace's own text", async (_as, io) => {
        const { reads, service, view } = drawer({ reader: withTools(false) });
        const forged = step({ input: io, output: io });
        reads.readTraceSummary.mockResolvedValueOnce(summaryOf({ input: SECRET, output: SECRET }));
        reads.readSpans.mockResolvedValue([chatStep, forged]);

        const header = await service.header(view);
        const spans = await service.spansFull(view);

        expect(header).toMatchObject({ input: PLACEHOLDER, output: PLACEHOLDER });
        expect(JSON.stringify([header, spans])).not.toContain(SECRET);
      });
    });

    describe.each(STEP_LAYOUTS)("and a step's answer holds tool steps with %s", (_layout, text) => {
      const answered = step({ output: { type: "text", value: text } });

      /** @scenario "A tool call an agent writes as labelled steps is hidden" */
      it("hides them from an outsider on the step and the header", async () => {
        const { reads, service, view } = drawer({ reader: withTools(false) });
        reads.readTraceSummary.mockResolvedValueOnce(summaryOf({ output: text }));
        reads.readSpans.mockResolvedValue([answered]);

        const header = await service.header(view);
        const spans = await service.spansFull(view);

        expect(header.output).toBe(PLACEHOLDER);
        expect(JSON.stringify([header, spans])).not.toContain("4471");
      });

      /** @scenario "A tool call an agent writes as labelled steps is hidden" */
      it.each<[string, Protections]>([
        ["a tools viewer", withTools(true)],
        ["anyone on a project without a rule", { ...readerSees, canSeeCapturedOutput: true }],
      ])("shows %s the answer as captured", async (_who, reader) => {
        const { reads, service, view } = drawer({ reader });
        reads.readTraceSummary.mockResolvedValueOnce(summaryOf({ output: text }));
        reads.readSpans.mockResolvedValue([answered]);

        const header = await service.header(view);
        const spans = await service.spansFull(view);

        expect(header.output).toBe(text);
        expect(spans[0]?.output).toBe(text);
      });
    });

    /** @scenario "A tool call an agent writes as text is hidden" */
    it.each(LABELLED_ANSWERS)("shows an outsider an ordinary answer: %s", async (output) => {
      const { reads, service, view } = drawer({ reader: withTools(false) });
      reads.readTraceSummary.mockResolvedValueOnce(summaryOf({ output }));
      reads.readSpans.mockResolvedValue([step({ output: { type: "text", value: output } })]);

      const header = await service.header(view);
      const spans = await service.spansFull(view);

      expect(header).toMatchObject({ output, outputRedacted: false });
      expect(spans[0]?.output).toBe(output);
    });

    /** @scenario "A JSON text that repeats a key shows only the value that was checked" */
    it("shows the question of a request that repeats a key, and not the value it hid", async () => {
      const { reads, service, view } = drawer({ reader: withTools(false) });
      const messages = JSON.stringify([said(QUESTION)]);
      const value = `{"messages":${messages},"result":"${SECRET}","result":null}`;
      reads.readSpans.mockResolvedValue([step({ input: { type: "text", value } })]);

      const header = await service.header(view);
      const spans = await service.spansFull(view);

      expect(header.input).toBe(QUESTION);
      expect(spans[0]?.input).toBe(`{"messages":${messages},"result":null}`);
    });

    /** @scenario "Messages of a supported format stay visible" */
    it.each(FORMATS)("shows the question and answer recorded as %s", async (_as, input, output) => {
      const { reads, service, view } = drawer({ reader: withTools(false) });
      reads.readSpans.mockResolvedValue([{ ...step({ input, output }), params: MODEL_STEP }]);

      const header = await service.header(view);
      const [shown] = await service.spansFull(view);

      expect(shown?.input).toContain(QUESTION);
      expect(shown?.output).toContain(ANSWER);
      expect(header).toMatchObject({
        input: QUESTION,
        output: ANSWER,
        inputRedacted: false,
        outputRedacted: false,
      });
    });

    describe("and Claude Code stored the step's text in log records", () => {
      const storedStep = { ...step({}), params: CLAUDE_CALL_ATTRIBUTES };
      const TEXTS = { question: QUESTION, answer: ANSWER };

      /** The drawer over stored spans, its log join the real one. */
      function claudeDrawer({ stored, texts }: { stored: OwnedSpan; texts?: typeof TEXTS }) {
        const opened = drawer({ reader: withTools(false) });
        const getLogsByTraceId = vi.fn<TraceLogRecordReader["getLogsByTraceId"]>(async () =>
          texts ? claudeCallLogRows(texts) : [],
        );
        const join = ClaudeCodeLogEnrichmentService.create({
          logRecords: { getLogsByTraceId },
          traceCanonicalisation: TraceCanonicalisationService.create(),
        });
        opened.reads.readSpans.mockResolvedValue([stored]);
        opened.reads.enrichSpansFromCodingAgentLogs.mockImplementation(({ projectId, ...trace }) =>
          join.enrichCodingAgentSpansFromLogs({ ...trace, tenantId: projectId }),
        );
        return { ...opened, getLogsByTraceId };
      }

      /** @scenario "Messages of a supported format stay visible" */
      it("shows the question and answer the joined step shows, from one read of the logs", async () => {
        const { service, view, getLogsByTraceId } = claudeDrawer({
          stored: storedStep,
          texts: TEXTS,
        });

        const header = await service.header(view);

        expect(header).toMatchObject({
          input: QUESTION,
          output: ANSWER,
          inputRedacted: false,
          outputRedacted: false,
        });
        expect(getLogsByTraceId).toHaveBeenCalledTimes(1);
        expect(getLogsByTraceId).toHaveBeenCalledWith({
          tenantId: READER,
          traceId: "trace-1",
          occurredAtMs: 1_000,
        });
        const [shown] = await service.spansFull(view);
        expect(shown).toMatchObject({ input: QUESTION, output: ANSWER });
      });

      /** @scenario "Joined text a span hides stays hidden on the trace" */
      it.each([
        [
          "the joined step is a tool call",
          {
            stored: { ...storedStep, params: { ...CLAUDE_CALL_ATTRIBUTES, tool_name: "lookup" } },
            texts: TEXTS,
          },
        ],
        ["the logs hold no text", { stored: storedStep }],
      ])("hides both when %s", async (_why, trace) => {
        const { service, view } = claudeDrawer(trace);

        const header = await service.header(view);
        const spans = await service.spansFull(view);

        expect(header).toMatchObject({ input: PLACEHOLDER, output: PLACEHOLDER });
        expect(JSON.stringify([header, spans])).not.toContain(ANSWER);
      });
    });

    describe("and a step's settings have tool words in them", () => {
      const plainStep = step({
        input: { type: "text", value: QUESTION },
        output: { type: "text", value: ANSWER },
      });

      /** @scenario "A step that only mentions a tool still shows its text" */
      it.each(ORDINARY_SETTINGS)("shows its question and answer with %s", async (_what, params) => {
        const { reads, service, view } = drawer({ reader: withTools(false) });
        reads.readSpans.mockResolvedValue([{ ...plainStep, params }]);

        const header = await service.header(view);
        const [shown] = await service.spansFull(view);

        expect(shown).toMatchObject({ input: QUESTION, output: ANSWER });
        expect(header).toMatchObject({ input: QUESTION, output: ANSWER });
      });

      /** @scenario "A step that names its tool is a tool call whatever its type" */
      it.each(MARKED_SETTINGS)("hides them with %s", async (_what, params) => {
        const { reads, service, view } = drawer({ reader: withTools(false) });
        reads.readSpans.mockResolvedValue([{ ...plainStep, params }]);

        const header = await service.header(view);
        const [shown] = await service.spansFull(view);

        expect(shown).toMatchObject({ input: PLACEHOLDER, output: PLACEHOLDER });
        expect(header).toMatchObject({ input: PLACEHOLDER, output: PLACEHOLDER });
      });
    });

    describe("and the trace holds a linked span of another project", () => {
      const toolTurn = step({
        input: { type: "chat_messages", value: [{ role: "tool", content: SECRET }] },
        output: { type: "json", value: { tool_result: SECRET } },
      });
      const spans: OwnedSpan[] = [
        { ...toolTurn, span_id: "reader-span" },
        { ...toolTurn, span_id: "owner-span", ownerProjectId: OWNER },
      ];

      /** @scenario "A linked span's tool data is hidden under its own project's rule" */
      it.each([
        ["owner's", withTools(true), withTools(false), "reader-span"],
        ["reader's", withTools(false), withTools(true), "owner-span"],
      ])("hides only the %s span content where that project does", async (...row) => {
        const [, reader, owner, shownSpan] = row;
        const { reads, service, view } = drawer({ reader, owner });
        reads.readSpansPage.mockResolvedValueOnce({ spans, total: 2 });
        reads.readSpansSince.mockResolvedValueOnce(spans);

        const page = await service.spansPage({ ...view, limit: 2, offset: 0 });
        const since = await service.spansSince({ ...view, sinceStartTimeMs: 0 });

        for (const read of [page.spans, since]) {
          const holding = read.filter((span) => JSON.stringify(span).includes(SECRET));
          expect(read).toHaveLength(2);
          expect(holding.map((span) => span.span_id)).toEqual([shownSpan]);
        }
      });
    });

    describe("and the project drops tool calls while a custom rule limits their arguments", () => {
      const protections: Protections = {
        ...readerSees,
        canSeeCapturedOutput: true,
        contentCategories: {
          input: visible,
          output: visible,
          system: visible,
          tools: { canSee: false, restrictVisibleTo: "no one" },
        },
        hiddenAttributes: [{ pattern: "ai.toolCall.args", visibleTo: "members of this project" }],
      };
      const identity = { name: "lookup", id: "call_1" };
      const call = { ...identity, args: { account: SECRET }, result: { balance: SECRET } };

      /** @scenario "A dropped tool call that a custom rule also limits keeps only its identity" */
      it("shows only the call's name and id, on the step and in a message", async () => {
        const { reads, service, view } = drawer({ reader: protections });
        const io = { type: "json" as const, value: { account: SECRET } };
        const toolStep = step({ type: "tool", input: io, output: io });
        reads.readSpans.mockResolvedValue([{ ...toolStep, params: { ai: { toolCall: call } } }]);

        const spans = await service.spansFull(view);
        const message = redactOutgoingContent({
          content: { input: SECRET, attributes: { "ai.toolCall": call } },
          protections,
          marker: REDACTED_MARKER,
        });

        expect(spans.map(({ params }) => params)).toEqual([
          {
            ai: {
              toolCall: {
                ...identity,
                args: "[REDACTED] (visible to members of this project)",
                result: "[REDACTED] (visible to no one)",
              },
            },
          },
        ]);
        expect(message.attributes).toEqual({
          "ai.toolCall": { ...identity, args: REDACTED_MARKER, result: REDACTED_MARKER },
        });
        expect(JSON.stringify([spans, message])).not.toContain(SECRET);
      });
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

describe("the trace views' span read with its total", () => {
  const stored = Array.from({ length: 3 }, (_, index) => ({
    ...chatStep,
    span_id: `step-${index}`,
  }));

  describe("when the read held every span of the trace", () => {
    /** @scenario "A trace that fits the span read is not marked as cut" */
    it("answers the spans the old read answers, and no cut", async () => {
      const { reads, service, view } = drawer();
      reads.readSpans.mockResolvedValue(stored);
      reads.readSpansWithTotal.mockResolvedValue({ spans: stored, total: stored.length });

      const read = await service.spansFullWithTotal(view);

      expect(read.spans).toEqual(await service.spansFull(view));
      expect(read.truncation).toBeNull();
    });
  });

  describe("when the read stopped at its ceiling", () => {
    /** @scenario "A trace larger than the span read says how many spans it holds" */
    it("says how many spans it shows of how many the trace holds", async () => {
      const { reads, service, view } = drawer();
      reads.readSpansWithTotal.mockResolvedValue({ spans: stored, total: 4000 });

      const read = await service.spansFullWithTotal(view);

      expect(read.spans).toHaveLength(3);
      expect(read.truncation).toEqual({ shownSpanCount: 3, totalSpanCount: 4000 });
    });

    it("reads the total under the opened trace's proof, after the withholding check", async () => {
      const { reads, service, view } = drawer();
      reads.readSpansWithTotal.mockResolvedValue({ spans: stored, total: 4000 });

      await service.spansFullWithTotal(view);

      expect(reads.assertTraceNotWithheld).toHaveBeenCalledTimes(1);
      expect(reads.readSpansWithTotal).toHaveBeenCalledWith(
        expect.objectContaining({ authorization: view.authorization, reads: "spans" }),
      );
    });
  });
});
