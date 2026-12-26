/**
 * span_output, first_user_message and max_tool_repeats through the whole hydration stage:
 * read, compute, assemble, with the unresolved and truncated counts the diagnostics report.
 * @see specs/lwql/online-evaluation-functions.feature
 */

import type {
  LangWatchQLAppFunctionCall,
  LangWatchQLProtections,
} from "@langwatch/analytics-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Span, Trace } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { EVERY_CATALOGUE_PERMISSION } from "../../../../services/__tests__/lwql-catalogue-access.fixture.ts";
import {
  LangWatchQLHydrationComputeService,
  type LangWatchQLTraceRenderer,
} from "../langwatch-ql-hydration-compute.service.ts";
import {
  LangWatchQLHydrationReadService,
  type LangWatchQLTraceSource,
} from "../langwatch-ql-hydration-read.service.ts";
import { LangWatchQLHydrationService } from "../langwatch-ql-hydration.service.ts";

type SpanSeed = {
  name: string;
  type?: "tool" | "llm" | "span";
  startedAt?: number;
  input?: Span["input"];
  output?: Span["output"];
};

function span(seed: SpanSeed, index: number): Span {
  return {
    span_id: `span-${index}`,
    trace_id: "trace-a",
    type: seed.type ?? "span",
    name: seed.name,
    input: seed.input ?? null,
    output: seed.output ?? null,
    timestamps: { started_at: seed.startedAt ?? index, finished_at: (seed.startedAt ?? index) + 1 },
  } as Span;
}

function trace({
  id = "trace-a",
  threadId = "thread-a",
  startedAt = 1,
  input,
  spans = [],
}: {
  id?: string;
  threadId?: string;
  startedAt?: number;
  input?: string;
  spans?: readonly SpanSeed[];
}): Trace {
  return {
    trace_id: id,
    project_id: "project-1",
    metadata: { thread_id: threadId },
    timestamps: { started_at: startedAt, inserted_at: startedAt, updated_at: startedAt },
    ...(input === undefined ? {} : { input: { value: input } }),
    spans: spans.map(span),
  };
}

const json = (value: unknown): Span["output"] => ({ type: "json", value }) as Span["output"];
const text = (value: string): Span["output"] => ({ type: "text", value });

/** The trace renderer, answering only what a test scripts; any other call throws by name. */
function renderer(overrides: Partial<LangWatchQLTraceRenderer> = {}): LangWatchQLTraceRenderer {
  return createApiFixture<LangWatchQLTraceRenderer>(overrides, "TraceApi renderer");
}

/** Trace input with no user text renders no LLM call messages either. */
const NO_LLM_MESSAGES = renderer({ renderTraceMessages: async () => null });

function hydration({
  traces = [],
  threadTraces = [],
  render = renderer(),
  maxHydratedValueBytes = 4_000_000,
  protections = { catalogue: EVERY_CATALOGUE_PERMISSION },
  protect = (entry) => entry,
}: {
  traces?: readonly Trace[];
  threadTraces?: readonly Trace[];
  render?: LangWatchQLTraceRenderer;
  maxHydratedValueBytes?: number;
  protections?: LangWatchQLProtections;
  /** What the trace read does to a stored trace under the protections it was handed. */
  protect?: (trace: Trace, protections: LangWatchQLProtections) => Trace;
}) {
  const readTraces = vi.fn<LangWatchQLTraceSource["readTraces"]>(async (input) =>
    traces
      .filter(
        (entry) => entry.project_id === input.projectId && input.traceIds.includes(entry.trace_id),
      )
      .map((entry) => protect(entry, input.protections)),
  );
  const source = createApiFixture<LangWatchQLTraceSource>(
    {
      readTraces,
      readThreadTraces: async ({ threadKeys }) =>
        threadTraces.filter((entry) => threadKeys.includes(String(entry.metadata.thread_id))),
    },
    "trace source",
  );
  const service = LangWatchQLHydrationService.create({
    reads: LangWatchQLHydrationReadService.create({ traces: source }),
    compute: LangWatchQLHydrationComputeService.create({ renderer: render }),
    runner: { executeLangWatchQLPass: vi.fn() },
    limits: { maxHydratedBytes: 32_000_000, maxHydratedValueBytes, maxReadBytes: 128_000_000 },
  });

  const run = (call: LangWatchQLAppFunctionCall, key = "trace-a") =>
    service.hydrate({
      projectIds: ["project-1"],
      protections,
      calls: [call],
      columns: [{ name: call.column, type: "String" }],
      rows: [{ [call.column]: key }],
    });

  return { run, readTraces };
}

const spanOutput = (spanName: string, path: string): LangWatchQLAppFunctionCall => ({
  column: "value",
  function: "span_output",
  options: [spanName, path],
});

const ORDER = { status: "shipped", items: [{ sku: "A1" }] };

describe("given span_output over a trace", () => {
  describe("when the named span returned JSON", () => {
    /** @scenario "span_output reads the output of the named span at a JSON path" */
    it("reads a field, and a list as its JSON text", async () => {
      const { run } = hydration({
        traces: [trace({ spans: [{ name: "get_order", output: json(ORDER) }] })],
      });

      expect((await run(spanOutput("get_order", "$.items[0].sku"))).rows).toEqual([
        { value: "A1" },
      ]);
      expect((await run(spanOutput("get_order", "$.items"))).rows).toEqual([
        { value: '[{"sku":"A1"}]' },
      ]);
    });

    /** @scenario "A path that names nothing in the output is null but resolved" */
    it("is null for a path naming nothing, and counts no unresolved key", async () => {
      const { run } = hydration({
        traces: [trace({ spans: [{ name: "get_order", output: json({ status: "shipped" }) }] })],
      });

      const result = await run(spanOutput("get_order", "$.date"));

      expect(result.rows).toEqual([{ value: null }]);
      expect(result.unresolvedKeys).toEqual([]);
    });
  });

  describe("when the named span returned text", () => {
    /** @scenario "The root path reads the whole output, and a text output comes back as it is" */
    it("reads the whole text at the root", async () => {
      const { run } = hydration({
        traces: [trace({ spans: [{ name: "summarise", output: text("All good") }] })],
      });

      expect((await run(spanOutput("summarise", "$"))).rows).toEqual([{ value: "All good" }]);
    });

    /** @scenario "A text output is read as JSON only below the root" */
    it("parses the text as JSON below the root, and keeps it as written at the root", async () => {
      const raw = '{"date": "2026-12-01"}';
      const { run } = hydration({
        traces: [trace({ spans: [{ name: "lookup", output: text(raw) }] })],
      });

      expect((await run(spanOutput("lookup", "$.date"))).rows).toEqual([{ value: "2026-12-01" }]);
      expect((await run(spanOutput("lookup", "$"))).rows).toEqual([{ value: raw }]);
    });

    /** @scenario "An output that is not JSON reads as null below the root" */
    it("is null below the root of a text that is not JSON", async () => {
      const { run } = hydration({
        traces: [trace({ spans: [{ name: "get_order", output: text("not json at all") }] })],
      });

      const result = await run(spanOutput("get_order", "$.status"));

      expect(result.rows).toEqual([{ value: null }]);
      expect(result.unresolvedKeys).toEqual([]);
    });
  });

  describe("when the trace ran the span twice", () => {
    /** @scenario "A trace that ran the span twice reads the call that started last" */
    it("reads the call that started last, whatever the order the spans were stored in", async () => {
      const { run } = hydration({
        traces: [
          trace({
            spans: [
              { name: "get_order", startedAt: 20, output: json({ status: "refunded" }) },
              { name: "get_order", startedAt: 10, output: json({ status: "shipped" }) },
            ],
          }),
        ],
      });

      expect((await run(spanOutput("get_order", "$.status"))).rows).toEqual([
        { value: "refunded" },
      ]);
    });
  });

  describe("when the trace has no span of that name", () => {
    /** @scenario "A trace with no span of that name is an unresolved key" */
    it("is null and counted as an unresolved key of span_output", async () => {
      const { run } = hydration({
        traces: [trace({ spans: [{ name: "other", output: json(ORDER) }] })],
      });

      const result = await run(spanOutput("get_order", "$"));

      expect(result.rows).toEqual([{ value: null }]);
      expect(result.unresolvedKeys).toEqual([
        { column: "value", function: "span_output", keys: 1 },
      ]);
    });
  });

  describe("when the named span has no output", () => {
    /** @scenario "A span that exists but has no output is null but resolved" */
    it("is null, with no unresolved key", async () => {
      const { run } = hydration({ traces: [trace({ spans: [{ name: "get_order" }] })] });

      const result = await run(spanOutput("get_order", "$.status"));

      expect(result.rows).toEqual([{ value: null }]);
      expect(result.unresolvedKeys).toEqual([]);
    });
  });

  describe("when the output is larger than the per-value ceiling", () => {
    /** @scenario "A span output larger than the per-value ceiling is cut and reported" */
    it("cuts the value to the ceiling and reports the cut", async () => {
      const { run } = hydration({
        traces: [trace({ spans: [{ name: "get_order", output: text("x".repeat(5_000)) }] })],
        maxHydratedValueBytes: 1_000,
      });

      const result = await run(spanOutput("get_order", "$"));

      const value = result.rows[0]?.value;
      expect(
        typeof value === "string" && new TextEncoder().encode(value).length,
      ).toBeLessThanOrEqual(1_000);
      expect(result.valueTruncations).toEqual([
        { column: "value", function: "span_output", values: 1 },
      ]);
    });
  });

  describe("when the named span is a tool call", () => {
    const PLACEHOLDER = "[REDACTED] (visible to members of this project)";
    const orderTrace = (output: Span["output"]) =>
      trace({ spans: [{ name: "get_order", type: "tool", output }] });

    const readAs = ({ canSeeTools }: { canSeeTools: boolean }) =>
      hydration({
        traces: [orderTrace(json(ORDER))],
        protections: {
          catalogue: EVERY_CATALOGUE_PERMISSION,
          canSeeCapturedInput: true,
          canSeeCapturedOutput: true,
          contentCategories: { tools: { canSee: canSeeTools } },
        },
        // Answers as the trace module does, from the protections the read was handed. The hiding
        // itself is proved in trace's trace-read-redaction.unlabelled-tools.unit.test.ts.
        protect: (entry, protections) =>
          protections.contentCategories?.tools?.canSee === false
            ? orderTrace(text(PLACEHOLDER))
            : entry,
      });

    /** @scenario "span_output of a tool span reads the placeholder for a caller who cannot see tool calls" */
    it("reads the placeholder for a caller who cannot see tool calls", async () => {
      const { run } = readAs({ canSeeTools: false });

      expect((await run(spanOutput("get_order", "$"))).rows).toEqual([{ value: PLACEHOLDER }]);
      expect((await run(spanOutput("get_order", "$.status"))).rows).toEqual([{ value: null }]);
    });

    /** @scenario "span_output of a tool span reads the placeholder for a caller who cannot see tool calls" */
    it("reads the value for a caller who can see tool calls", async () => {
      const { run } = readAs({ canSeeTools: true });

      expect((await run(spanOutput("get_order", "$"))).rows).toEqual([
        { value: JSON.stringify(ORDER) },
      ]);
      expect((await run(spanOutput("get_order", "$.status"))).rows).toEqual([{ value: "shipped" }]);
    });
  });

  describe("when the key names a trace of another project", () => {
    /** @scenario "A key naming another tenant's trace hydrates to nothing" */
    it("asks only this project with the caller's protections, and finds nothing", async () => {
      const { run, readTraces } = hydration({
        traces: [
          trace({
            id: "trace-other",
            spans: [{ name: "get_order", output: json(ORDER) }],
          }),
        ].map((entry) => ({ ...entry, project_id: "project-2" })),
      });

      const result = await run(spanOutput("get_order", "$"), "trace-other");

      expect(readTraces).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: "project-1",
          protections: { catalogue: EVERY_CATALOGUE_PERMISSION },
        }),
      );
      expect(readTraces.mock.calls.every(([input]) => input.projectId === "project-1")).toBe(true);
      expect(result.rows).toEqual([{ value: null }]);
      expect(result.unresolvedKeys).toEqual([
        { column: "value", function: "span_output", keys: 1 },
      ]);
    });
  });
});

const FIRST_USER_MESSAGE: LangWatchQLAppFunctionCall = {
  column: "question",
  function: "first_user_message",
  options: [],
};

const chat = (...messages: readonly { role: string; content: string }[]) =>
  JSON.stringify(messages);

describe("given first_user_message over a conversation", () => {
  describe("when several traces carry user messages", () => {
    /** @scenario "first_user_message reads the message that opened the conversation" */
    it("reads the oldest trace's user message, whatever order the read answered in", async () => {
      const { run } = hydration({
        threadTraces: [
          trace({ id: "trace-b", startedAt: 20, input: "Thanks" }),
          trace({ id: "trace-a", startedAt: 10, input: "Where is my order?" }),
        ],
      });

      expect((await run(FIRST_USER_MESSAGE, "thread-a")).rows).toEqual([
        { question: "Where is my order?" },
      ]);
    });

    /** @scenario "The earliest user message of the first trace wins over later ones in its history" */
    it("reads the earliest user message of the first trace's chat history", async () => {
      const { run } = hydration({
        threadTraces: [
          trace({
            input: chat(
              { role: "system", content: "Be brief" },
              { role: "user", content: "Hi" },
              { role: "assistant", content: "Hello" },
              { role: "user", content: "Cancel my plan" },
            ),
          }),
        ],
      });

      expect((await run(FIRST_USER_MESSAGE, "thread-a")).rows).toEqual([{ question: "Hi" }]);
    });
  });

  describe("when the thread read stops at its ceiling with no user text", () => {
    /** @scenario "A conversation cut at the per-thread ceiling with no user text is unresolved" */
    it("reports the thread unresolved instead of a null that claims there is none", async () => {
      const assistantOnly = Array.from({ length: 1_000 }, (_, index) =>
        trace({
          id: `trace-${index}`,
          startedAt: index,
          input: chat({ role: "assistant", content: "Hello?" }),
        }),
      );
      const { run } = hydration({ threadTraces: assistantOnly, render: NO_LLM_MESSAGES });

      const result = await run(FIRST_USER_MESSAGE, "thread-a");

      expect(result.rows).toEqual([{ question: null }]);
      expect(result.unresolvedKeys).toEqual([
        { column: "question", function: "first_user_message", keys: 1 },
      ]);
    });
  });

  describe("when the oldest trace's input is an empty message list", () => {
    /** @scenario "An oldest trace whose input is an empty message list is skipped" */
    it("skips it and reads the next trace's user message", async () => {
      const { run } = hydration({
        threadTraces: [
          trace({ id: "trace-a", startedAt: 10, input: "[]" }),
          trace({ id: "trace-b", startedAt: 20, input: "Where is my order?" }),
        ],
        render: NO_LLM_MESSAGES,
      });

      expect((await run(FIRST_USER_MESSAGE, "thread-a")).rows).toEqual([
        { question: "Where is my order?" },
      ]);
    });
  });

  describe("when the first trace has no captured input", () => {
    /** @scenario "A trace with no captured input falls back to its LLM span's input messages" */
    it("reads its chosen LLM call's input messages", async () => {
      const renderTraceMessages = vi.fn(async () =>
        chat({ role: "user", content: "Where is my order?" }),
      );
      const { run } = hydration({
        threadTraces: [trace({})],
        render: renderer({ renderTraceMessages }),
      });

      expect((await run(FIRST_USER_MESSAGE, "thread-a")).rows).toEqual([
        { question: "Where is my order?" },
      ]);
      expect(renderTraceMessages).toHaveBeenCalledWith(expect.objectContaining({ side: "input" }));
    });
  });

  describe("when no trace carries a user message", () => {
    /** @scenario "A conversation with no user text anywhere is null" */
    it("is null, and resolved, since the conversation exists", async () => {
      const { run } = hydration({
        threadTraces: [trace({ input: chat({ role: "assistant", content: "Hello?" }) })],
        render: NO_LLM_MESSAGES,
      });

      const result = await run(FIRST_USER_MESSAGE, "thread-a");

      expect(result.rows).toEqual([{ question: null }]);
      expect(result.unresolvedKeys).toEqual([]);
    });
  });
});

const MAX_TOOL_REPEATS: LangWatchQLAppFunctionCall = {
  column: "repeats",
  function: "max_tool_repeats",
  options: [],
};

const tool = (name: string, input: unknown): SpanSeed => ({
  name,
  type: "tool",
  input: json(input),
});

describe("given max_tool_repeats over a trace", () => {
  /** @scenario "max_tool_repeats counts the biggest group of tool calls with the same name and input" */
  it("counts the most repeated call of one tool with one input", async () => {
    const { run } = hydration({
      traces: [
        trace({
          spans: [
            tool("search", { q: "refund" }),
            tool("search", { q: "refund" }),
            tool("search", { q: "order" }),
            tool("search", { q: "refund" }),
            tool("get_order", { q: "refund" }),
            { name: "search", type: "llm", input: json({ q: "refund" }) },
          ],
        }),
      ],
    });

    expect((await run(MAX_TOOL_REPEATS)).rows).toEqual([{ repeats: 3 }]);
  });

  /** @scenario "Inputs that differ only in key order are the same input" */
  it("compares inputs with their keys sorted", async () => {
    const { run } = hydration({
      traces: [
        trace({
          spans: [tool("search", { q: "a", page: 1 }), tool("search", { page: 1, q: "a" })],
        }),
      ],
    });

    expect((await run(MAX_TOOL_REPEATS)).rows).toEqual([{ repeats: 2 }]);
  });

  /** @scenario "A trace that called no tool counts zero" */
  it("counts zero when the trace called no tool", async () => {
    const { run } = hydration({
      traces: [trace({ spans: [{ name: "chat", type: "llm" }] })],
    });

    expect((await run(MAX_TOOL_REPEATS)).rows).toEqual([{ repeats: 0 }]);
  });
});

const TOOL_NAMES: LangWatchQLAppFunctionCall = {
  column: "tools",
  function: "tool_names",
  options: [],
};

describe("given tool_names over a trace", () => {
  /** @scenario "tool_names lists each tool a trace called once, in the order it first called it" */
  it("lists each tool span's name once, by when it first started", async () => {
    const { run } = hydration({
      traces: [
        trace({
          spans: [
            { name: "issue_refund", type: "tool", startedAt: 30 },
            { name: "lookup_order", type: "tool", startedAt: 10 },
            { name: "chat", type: "llm", startedAt: 5 },
            { name: "lookup_order", type: "tool", startedAt: 40 },
          ],
        }),
      ],
    });

    expect((await run(TOOL_NAMES)).rows).toEqual([{ tools: "lookup_order, issue_refund" }]);
  });

  /** @scenario "A trace that called no tool has no tool names" */
  it("is null when the trace called no tool", async () => {
    const { run } = hydration({
      traces: [trace({ spans: [{ name: "chat", type: "llm" }] })],
    });

    expect((await run(TOOL_NAMES)).rows).toEqual([{ tools: null }]);
  });
});
