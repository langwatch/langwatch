/**
 * A span that names its tool is a tool call whatever its type, for a viewer outside the audience.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import type { CategoryVisibility, Protections, Span, Trace } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { createTestSpan } from "../../../../eventing/__tests__/trace-summary-test.fixtures.ts";
import {
  MARKED_SETTINGS,
  ORDINARY_SETTINGS,
} from "../../../../rules/__tests__/trace-tool-step.fixtures.ts";
import { traceReadMapperPorts } from "../../../../rules/trace-read-mapper-ports.rules.ts";
import { mapSpansToDetailDtos } from "../../../../rules/trace-read-mappers.rules.ts";
import { mapNormalizedSpanToSpan } from "../../../legacy/rules/trace-legacy-span-mapping.rules.ts";
import { applyTraceProtections } from "../trace-read-redaction.rules.ts";
import { redactSpanContent } from "../trace-visibility-teaser.rules.ts";

const SECRET = "The balance is 912.40 on account 4471.";
const P = "[REDACTED] (visible to Admins)";
const visible: CategoryVisibility = { canSee: true, restrictVisibleTo: null };

function viewerWith(canSee: boolean): Protections {
  return {
    canSeeCapturedInput: true,
    canSeeCapturedOutput: true,
    contentCategories: {
      input: visible,
      output: visible,
      system: visible,
      tools: { canSee, restrictVisibleTo: "Admins" },
    },
  };
}

const outsider = viewerWith(false);
const insider = viewerWith(true);

/** A trace whose answer is the plain text its one step returned. */
function traceOf({
  type,
  params,
  name = "step",
}: {
  type: string;
  params: Record<string, unknown>;
  name?: string;
}): Trace {
  const span = {
    span_id: "span-1",
    trace_id: "trace-1",
    type,
    name,
    timestamps: { started_at: 1_000, finished_at: 2_000 },
    input: { type: "text", value: SECRET },
    output: { type: "text", value: SECRET },
    params,
  } as Span;

  return {
    trace_id: "trace-1",
    project_id: "project-1",
    metadata: {},
    timestamps: { started_at: 1_000, inserted_at: 2_000, updated_at: 2_000 },
    input: { value: SECRET },
    output: { value: SECRET },
    spans: [span],
  };
}

const detailRead = (trace: Trace, protections: Protections) =>
  mapSpansToDetailDtos({ spans: trace.spans ?? [], protections, ports: traceReadMapperPorts })[0];

/** What ties a span to one tool call, flat as it is stored and nested as a read carries it. */
const TOOL_MARKS: [mark: string, params: Record<string, unknown>][] = [
  ["gen_ai.tool.name", { gen_ai: { tool: { name: "lookup" } } }],
  ["a flat gen_ai.tool.name", { "gen_ai.tool.name": "lookup" }],
  ["tool.name", { tool: { name: "lookup" } }],
  ["tool.id", { tool: { id: "call_1" } }],
  ["tool_name", { tool_name: "lookup" }],
  ["toolName", { toolName: "lookup" }],
  ["mcp_tool.name", { mcp_tool: { name: "lookup" } }],
  ["pi.tool.name", { pi: { tool: { name: "lookup" } } }],
  ["ai.toolCall.name", { ai: { toolCall: { name: "lookup" } } }],
  ["a flat ai.toolCall.name", { "ai.toolCall.name": "lookup" }],
  ["an MCP tools/call", { mcp: { method: { name: "tools/call" } } }],
  ["an execute_tool operation", { gen_ai: { operation: { name: "execute_tool" } } }],
  ["Vercel AI's operation name", { operation: { name: "ai.toolCall" } }],
  ["an OpenInference TOOL kind", { openinference: { span: { kind: "TOOL" } } }],
  ["a Traceloop tool kind", { traceloop: { span: { kind: "tool" } } }],
  ["a Mastra MCP call", { mastra: { span: { type: "mcp_tool_call" } } }],
  ["gen_ai.tool.type", { "gen_ai.tool.type": "function" }],
  ["gen_ai.tool.description", { "gen_ai.tool.description": "Looks an account up" }],
  ["tool.description", { "tool.description": "Looks an account up" }],
  ["tool.parameters", { "tool.parameters": '{"type":"object"}' }],
  ["a span.type of tool", { "span.type": "tool" }],
  ["a span.kind of TOOL", { "span.kind": "TOOL" }],
  ["mcp.tool.name", { "mcp.tool.name": "lookup" }],
  ["tool_call.function.name", { "tool_call.function.name": "lookup" }],
  ["function_tool.name", { "function_tool.name": "lookup" }],
  ["a bare function_tool", { function_tool: "lookup" }],
  ["function_call.name", { "function_call.name": "lookup" }],
  ["a bare function_call", { function_call: "lookup" }],
  ["a function's arguments", { function: { name: "answer", arguments: "{}" } }],
  ["flat function.arguments", { "function.name": "lookup", "function.arguments": "acct 991" }],
  ["function_arguments", { function_name: "lookup", function_arguments: "acct 991" }],
  ["function_args", { function_name: "lookup", function_args: { acct: "991" } }],
  ["function.input", { "function.input": "acct 991" }],
  ["function.output", { "function.output": "balance 9120" }],
  ["function_result", { function_result: "balance 9120" }],
  ["function.call_id", { "function.call_id": "call_1" }],
  ["function_call_id", { function_call_id: "call_1" }],
  ["a tool beside custom metadata", { metadata: { tool: "crm" }, "tool.name": "lookup" }],
  ["a bare tool", { tool: "lookup" }],
  ["an rpc.method of tools/call", { "rpc.method": "tools/call" }],
  ["Vercel AI's operation with the step's name", { "operation.name": "ai.toolCall support" }],
  ["a vendor never seen", { "acme.tool.name": "neverSeen" }],
  ["a vendor never seen, nested", { acme: { agent: { toolName: "neverSeen" } } }],
  ["a vendor's own kind", { "acme.step.kind": "acme_tool_call" }],
  ["a numbered argument", { "acme.tool_args_0": "4" }],
  ...MARKED_SETTINGS,
];

describe("given a step that returned plain text and is not typed as a tool", () => {
  describe.each(TOOL_MARKS)("when its attributes hold %s", (_mark, params) => {
    /** @scenario "A step that names its tool is a tool call whatever its type" */
    it.each(["span", "agent", "llm"])("hides the text of a step of type %s", (type) => {
      const trace = traceOf({ type, params });
      const shown = applyTraceProtections(trace, outsider);

      expect(shown.spans?.[0]?.input).toEqual({ type: "text", value: P });
      expect(shown.spans?.[0]?.output).toEqual({ type: "text", value: P });
      expect(shown.input).toEqual({ value: P });
      expect(shown.output).toEqual({ value: P });
      expect(JSON.stringify(detailRead(trace, outsider))).not.toContain("4471");
    });

    /** @scenario "A step that names its tool is a tool call whatever its type" */
    it("shows a viewer who can see tool calls the trace as captured", () => {
      const trace = traceOf({ type: "span", params });

      expect(applyTraceProtections(trace, insider)).toEqual(trace);
    });
  });

  describe.each<[what: string, params: Record<string, unknown>]>([
    ["no tool", {}],
    [
      "OpenTelemetry's tool definitions",
      { gen_ai: { tool: { definitions: '[{"name":"lookup"}]' } } },
    ],
    ["OpenInference's tool definitions", { llm: { tools: [{ tool: { name: "lookup" } }] } }],
    ["a chat operation", { gen_ai: { operation: { name: "chat" } } }],
    ["another MCP method", { mcp: { method: { name: "ping" } } }],
    ["a list of MCP's tools", { "mcp.method.name": "tools/list" }],
    ["a choice of tool", { "gen_ai.request.tool_choice.function.name": "lookup" }],
    ["a choice of any tool", { tool_choice: { type: "tool" }, function_call: "auto" }],
    ["counts and limits", { max_tool_calls: 3, tool_input_tokens: 9, "tool.call.count": 2 }],
    ["that it asked for a tool", { response: { has_tool_call: true }, tool_calls: 1 }],
    ["a flat list of tools", { "llm.tools.0.tool.name": "lookup" }],
    ["a call in a message", { "llm.output_messages.0.message.tool_calls.0.tool_call.id": "c1" }],
    ["a call id in a prompt", { "gen_ai.prompt.2.tool_call_id": "call_1" }],
    ["the call it asked for", { "llm.function_call": '{"name":"lookup"}' }],
    ["the line it was called from", { "code.function.name": "answer", "code.function": "answer" }],
    ["a function's name", { "function.name": "answer" }],
    ["a function_name", { function_name: "handler" }],
    ["a cloud function's name", { "aws.lambda.function_name": "answer" }],
    ["a function's arguments in custom metadata", { metadata: { function_args: "acct 991" } }],
    ["code.function's arguments", { "code.function.arguments": "(acct)" }],
    ["a tool in custom metadata", { "metadata.tool": "crm" }],
    ["a tool's name in nested metadata", { metadata: { tool_name: "crm", type: "tool" } }],
    ["a tool in telemetry metadata", { "ai.telemetry.metadata.tool": "crm" }],
    ["Vercel AI's telemetry name", { "ai.telemetry.functionId": "support-tool" }],
    ["a tool it could not find", { "error.type": "unknown_tool" }],
    ["the word tool in another key", { "acme.toolRunner": "v2", "acme.toolkit.name": "bank" }],
    ...ORDINARY_SETTINGS,
  ])("when its attributes hold %s", (_what, params) => {
    /** @scenario "A step that only mentions a tool still shows its text" */
    it("shows the text to a viewer who cannot see tool calls", () => {
      const trace = traceOf({ type: "llm", params });
      const shown = applyTraceProtections(trace, outsider);

      expect(shown.spans?.[0]?.input).toEqual({ type: "text", value: SECRET });
      expect(shown.spans?.[0]?.output).toEqual({ type: "text", value: SECRET });
      expect(shown.input).toEqual({ value: SECRET });
      expect(shown.output).toEqual({ value: SECRET });
      expect(detailRead(trace, outsider)).toMatchObject({ input: SECRET, output: SECRET });
    });
  });
});

describe("given an agent whose name has the word tool in it", () => {
  // The name is free text: it says what someone called the step, not that the step is a tool.
  const trace = traceOf({ type: "agent", params: {}, name: "tool-router" });

  /** @scenario "A step that only mentions a tool still shows its text" */
  it("shows its text to a viewer who cannot see tool calls", () => {
    const shown = applyTraceProtections(trace, outsider);

    expect(shown.spans?.[0]?.output).toEqual({ type: "text", value: SECRET });
    expect(shown.output).toEqual({ value: SECRET });
  });
});

/** Stored attributes where nesting one key drops another, so the mark can go with it. */
const COLLISIONS: [collision: string, attributes: Record<string, unknown>][] = [
  ["a name, then its parent", { "gen_ai.tool.name": "lookup", "gen_ai.tool": "billing" }],
  ["a parent, then the name", { "gen_ai.tool": "billing", "gen_ai.tool.name": "lookup" }],
  ["a result, then its parent", { "gen_ai.tool.call.result": "ok", "gen_ai.tool": "billing" }],
  ["a parent, then a key that is no mark", { tool: "lookup", "tool.version": "2" }],
  ["a name, then the root of its key", { "gen_ai.tool.name": "lookup", gen_ai: "v1" }],
];

describe("given stored attributes that cannot all be nested", () => {
  describe.each(COLLISIONS)("when they are %s", (_collision, attributes) => {
    const span = mapNormalizedSpanToSpan(
      createTestSpan({
        spanAttributes: {
          "langwatch.span.type": "span",
          "langwatch.output": SECRET,
          ...attributes,
        },
      }),
    );
    const trace = { ...traceOf({ type: "span", params: {} }), spans: [span] };

    /** @scenario "A step's tool mark is not lost on the way to a reader" */
    it("hides the text from a viewer who cannot see tool calls", () => {
      expect(JSON.stringify(applyTraceProtections(trace, outsider))).not.toContain("4471");
      expect(JSON.stringify(detailRead(trace, outsider))).not.toContain("4471");
    });

    /** @scenario "A step's tool mark is not lost on the way to a reader" */
    it("shows a viewer who can see tool calls the trace as captured", () => {
      expect(applyTraceProtections(trace, insider)).toEqual(trace);
    });
  });
});

describe("given a tool step cut to the plan's preview before it is protected", () => {
  const captured = traceOf({ type: "span", params: { acme: { tool: { name: "neverSeen" } } } });
  const trace = { ...captured, spans: captured.spans?.map(redactSpanContent) };

  /** @scenario "A step's tool mark is not lost on the way to a reader" */
  it("hides the preview from a viewer who cannot see tool calls", () => {
    const shown = applyTraceProtections(trace, outsider).spans?.[0];

    expect(shown?.output).toEqual({ type: "text", value: P });
  });
});

const SMOLAGENTS = "openinference.instrumentation.smolagents";

/** A trace of one stored step whose input and output are plain text, as `scopeName` sent it. */
function storedStepOf({ scopeName, type }: { scopeName: string; type?: string }): Trace {
  const stored = createTestSpan({
    name: "Step 1",
    spanAttributes: {
      "langwatch.input": SECRET,
      "langwatch.output": SECRET,
      ...(type === undefined ? {} : { "langwatch.span.type": type }),
    },
  });
  const span = mapNormalizedSpanToSpan({
    ...stored,
    instrumentationScope: { name: scopeName, version: null },
  });

  return { ...traceOf({ type: "span", params: {} }), spans: [span] };
}

describe("given a step whose library leaves a tool's result unmarked", () => {
  describe.each([undefined, "chain", "unknown"])("when its type is %s", (type) => {
    const trace = storedStepOf({ scopeName: SMOLAGENTS, type });

    /** @scenario "A generic step of a library that leaves tool results unmarked is hidden" */
    it("hides its text from a viewer who cannot see tool calls", () => {
      const shown = applyTraceProtections(trace, outsider);

      expect(shown.spans?.[0]?.input).toEqual({ type: "text", value: P });
      expect(shown.spans?.[0]?.output).toEqual({ type: "text", value: P });
      expect(JSON.stringify(shown)).not.toContain("4471");
      expect(JSON.stringify(detailRead(trace, outsider))).not.toContain("4471");
    });

    /** @scenario "A generic step of a library that leaves tool results unmarked is hidden" */
    it("shows a viewer who can see tool calls the trace as captured", () => {
      expect(applyTraceProtections(trace, insider)).toEqual(trace);
    });
  });

  /** @scenario "A generic step of a library that leaves tool results unmarked is hidden" */
  it.each([
    ["a model's step of that library", { scopeName: SMOLAGENTS, type: "llm" }],
    ["an agent's step of that library", { scopeName: SMOLAGENTS, type: "agent" }],
    ["the same step of another library", { scopeName: "acme.instrumentation", type: "chain" }],
    ["the same untyped step of another library", { scopeName: "acme.instrumentation" }],
  ])("still shows the text of %s", (_step, sent) => {
    const trace = storedStepOf(sent);

    expect(applyTraceProtections(trace, outsider).spans?.[0]).toMatchObject({
      input: { value: SECRET },
      output: { value: SECRET },
    });
    expect(detailRead(trace, outsider)).toMatchObject({ input: SECRET, output: SECRET });
  });
});

/** Tool data an agent's step returned, in shapes that were shown as a tool turn or a message. */
const LEAKS: [shape: string, value: unknown][] = [
  ["a customer beside a call id", { tool_call_id: "call_1", id: "cust_9", name: "Quillfeather" }],
  [
    "a message of a tool's type",
    { messages: [{ role: "user", type: "ToolMessage", content: "Quillfeather" }] },
  ],
];

describe("given an agent's step that returned tool data in a borrowed shape", () => {
  describe.each(LEAKS)("when it is %s", (_shape, value) => {
    const captured = traceOf({ type: "agent", params: {} });
    const span = { ...captured.spans?.[0], output: { type: "json", value } } as Span;
    const trace = { ...captured, spans: [span] };

    /** @scenario "Content of an unknown shape is hidden" */
    it("hides it from a viewer who cannot see tool calls", () => {
      const shown = applyTraceProtections(trace, outsider).spans?.[0];

      expect(JSON.stringify(shown?.output)).not.toMatch(/Quillfeather|cust_9|call_1/);
      expect(JSON.stringify(detailRead(trace, outsider))).not.toMatch(/Quillfeather|cust_9|call_1/);
    });

    /** @scenario "Content of an unknown shape is hidden" */
    it("shows a viewer who can see tool calls the trace as captured", () => {
      expect(applyTraceProtections(trace, insider)).toEqual(trace);
    });
  });
});
