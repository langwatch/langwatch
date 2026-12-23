/**
 * Attributes that may repeat a tool's error, a trace's metadata, and the light summary row's
 * answer to which spans are tool calls. @see modules/trace/specs/trace-viewer-protection.feature
 */
import {
  baseSpanSchema,
  type CategoryVisibility,
  type Protections,
  type Span,
  type SpanSummaryRow,
  type Trace,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  applyTraceProtections,
  createSpanAttributeRedactor,
  mayReadAttributeKey,
  toolCallEventSpanIds,
} from "../trace-read-redaction.rules.ts";

const SECRET = "acct 4471 missing";
const P = "[REDACTED] (visible to Admins)";
const visible: CategoryVisibility = { canSee: true, restrictVisibleTo: null };
const hidden: CategoryVisibility = { canSee: false, restrictVisibleTo: "Admins" };

function viewerWith(tools: CategoryVisibility, overrides: Partial<Protections> = {}): Protections {
  return {
    canSeeCapturedInput: true,
    canSeeCapturedOutput: true,
    contentCategories: { input: visible, output: visible, system: visible, tools },
    ...overrides,
  };
}

function span(overrides: Partial<Span>): Span {
  return baseSpanSchema.parse({
    span_id: "agent-span",
    trace_id: "trace-1",
    type: "agent",
    timestamps: { started_at: 1_000, finished_at: 2_000 },
    ...overrides,
  });
}

const TOOL_SPAN = span({ span_id: "tool-span", parent_id: "agent-span", type: "tool" });

function traceOf(overrides: Partial<Trace> & Pick<Trace, "spans">): Trace {
  return {
    trace_id: "trace-1",
    project_id: "project-1",
    metadata: {},
    timestamps: { started_at: 1_000, inserted_at: 2_000, updated_at: 2_000 },
    ...overrides,
  };
}

const paramsRead = (params: Record<string, unknown>, protections: Protections) =>
  applyTraceProtections(traceOf({ spans: [span({ params }), TOOL_SPAN] }), protections).spans?.[0]
    ?.params;

describe("given a span above a failed tool that records its error in status attributes", () => {
  const captured = {
    error: SECRET,
    status: { message: SECRET },
    span: { error: { message: SECRET } },
    otel: { status_code: "ERROR", status_description: SECRET },
  };

  describe("when a viewer who cannot see tool calls opens the trace", () => {
    /** @scenario "A tool's error repeated by the spans above it is hidden" */
    it("hides the text and keeps the status code", () => {
      expect(paramsRead(captured, viewerWith(hidden))).toEqual({
        error: P,
        status: { message: P },
        span: { error: { message: P } },
        otel: { status_code: "ERROR", status_description: P },
      });
    });

    /** @scenario "A tool's error repeated by the spans above it is hidden" */
    it.each([true, false, 500, "true"])("keeps an error attribute that is only %s", (error) => {
      expect(paramsRead({ error }, viewerWith(hidden))).toEqual({ error });
    });
  });

  describe("when a viewer who can see tool calls opens the trace", () => {
    /** @scenario "A tool's error repeated by the spans above it is hidden" */
    it("reads them as captured", () => {
      expect(paramsRead(captured, viewerWith(visible))).toEqual(captured);
    });
  });
});

describe("given a trace whose metadata holds a tool's arguments and error text", () => {
  const metadata = {
    user_id: "ana",
    plan: "pro",
    tool_input: SECRET,
    error: SECRET,
    history: JSON.stringify([{ role: "tool", tool_call_id: "call_1", content: SECRET }]),
  };
  const captured = traceOf({ metadata, spans: [span({}), TOOL_SPAN] });

  describe("when it is read over REST by a viewer who cannot see tool calls", () => {
    /** @scenario "Tool content in a trace's metadata is hidden over REST" */
    it("hides them and keeps the rest", () => {
      expect(applyTraceProtections(captured, viewerWith(hidden)).metadata).toEqual({
        user_id: "ana",
        plan: "pro",
        tool_input: P,
        error: P,
        history: JSON.stringify([{ role: "tool", tool_call_id: "call_1", content: P }]),
      });
    });
  });

  describe("when a custom rule hides another of its keys", () => {
    /** @scenario "Tool content in a trace's metadata is hidden over REST" */
    it("hides that key too", () => {
      const protections = viewerWith(visible, {
        hiddenAttributes: [{ pattern: "plan", visibleTo: "Admins" }],
      });

      expect(applyTraceProtections(captured, protections).metadata).toEqual({
        ...metadata,
        plan: P,
      });
    });
  });

  describe("when it is read by a viewer who can see tool calls", () => {
    /** @scenario "Tool content in a trace's metadata is hidden over REST" */
    it("returns it as captured", () => {
      expect(applyTraceProtections(captured, viewerWith(visible)).metadata).toBe(metadata);
    });
  });
});

function summaryRow(row: Partial<SpanSummaryRow> & Pick<SpanSummaryRow, "spanId">): SpanSummaryRow {
  return {
    parentSpanId: null,
    spanName: "step",
    durationMs: 1,
    statusCode: 1,
    spanType: "span",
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

describe("given the light summary rows of a trace's spans", () => {
  const rows = [
    summaryRow({ spanId: "typed", spanType: "tool" }),
    summaryRow({ spanId: "linked", carriesToolCall: true }),
    summaryRow({ spanId: "ordinary", carriesToolCall: false }),
  ];

  /** @scenario "The span summary and the span detail agree on which spans are tool calls" */
  it("counts a span its attributes tie to a tool call, and one with no row, as a tool's", () => {
    const events = ["typed", "linked", "ordinary", "unread"].map((spanId) => ({ spanId }));

    expect([...toolCallEventSpanIds({ events, rows })]).toEqual(["typed", "linked", "unread"]);
  });
});

describe("given a braided trace where two projects' spans share one id", () => {
  const readerSpan = { spanId: "shared" };
  const ownerSpan = { spanId: "shared", ownerProjectId: "proj_specialists" };
  const events = [readerSpan, ownerSpan];

  /** @scenario "A span id two projects share counts as a tool call when either span is one" */
  it.each([
    { side: "owner", readerType: "llm", ownerType: "tool" },
    { side: "reader", readerType: "tool", ownerType: "llm" },
  ])("counts the id as a tool's when only the $side's span is one", ({ readerType, ownerType }) => {
    const rows = [
      summaryRow({ ...readerSpan, spanType: readerType }),
      summaryRow({ ...ownerSpan, spanType: ownerType }),
    ];

    expect([...toolCallEventSpanIds({ events, rows })]).toEqual(["shared"]);
    expect([...toolCallEventSpanIds({ events, rows: rows.toReversed() })]).toEqual(["shared"]);
  });

  /** @scenario "A span id two projects share counts as a tool call when either span is one" */
  it("does not count the id as a tool's when neither span is one", () => {
    const rows = [summaryRow(readerSpan), summaryRow(ownerSpan)];

    expect([...toolCallEventSpanIds({ events, rows })]).toEqual([]);
  });

  /** @scenario "A span id two projects share counts as a tool call when either span is one" */
  it("counts the id as a tool's when an event's own span was not read", () => {
    const rows = [summaryRow(readerSpan)];

    expect([...toolCallEventSpanIds({ events, rows })]).toEqual(["shared"]);
    expect([...toolCallEventSpanIds({ events: [readerSpan], rows })]).toEqual([]);
  });
});

describe("given the attributes holding a trace's media references", () => {
  const mediaRefKeys = [
    "langwatch.reserved.media_refs.input",
    "langwatch.reserved.media_refs.output",
    "langwatch.reserved.media_refs.input.0.url",
  ];
  const mayRead = (key: string, tools: CategoryVisibility) =>
    mayReadAttributeKey({ key, isEventAttribute: false, protections: viewerWith(tools) });

  /** @scenario "The addresses of a tool's images are withheld from facets and filters" */
  it.each(mediaRefKeys)("hides %s from a viewer who cannot see tool calls", (key) => {
    expect(mayRead(key, hidden)).toBe(false);
  });

  /** @scenario "The addresses of a tool's images are withheld from facets and filters" */
  it.each(mediaRefKeys)("lets a viewer who can see tool calls read %s", (key) => {
    expect(mayRead(key, visible)).toBe(true);
  });
});

describe("given one read's protections asked about span after span", () => {
  const redactorFor = (protections: Protections, isToolCall: boolean) =>
    createSpanAttributeRedactor({ protections, isToolCall, mayRepeatToolError: true });

  /** @scenario "A tool span keeps only the attributes that carry no content" */
  it("builds each redactor once, and never shares one between viewers", () => {
    const dave = viewerWith(hidden);

    expect(redactorFor(dave, true)).toBe(redactorFor(dave, true));
    expect(redactorFor(dave, true)).not.toBe(redactorFor(dave, false));
    expect(redactorFor(dave, true)).not.toBe(redactorFor(viewerWith(visible), true));
  });
});
