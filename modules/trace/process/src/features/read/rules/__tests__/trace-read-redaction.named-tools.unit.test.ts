/**
 * A span that names its tool is a tool call whatever its type, for a viewer outside the audience.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import type { CategoryVisibility, Protections, Span, Trace } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { traceReadMapperPorts } from "../../../../rules/trace-read-mapper-ports.rules.ts";
import { mapSpansToDetailDtos } from "../../../../rules/trace-read-mappers.rules.ts";
import { applyTraceProtections } from "../trace-read-redaction.rules.ts";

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
function traceOf({ type, params }: { type: string; params: Record<string, unknown> }): Trace {
  const span = {
    span_id: "span-1",
    trace_id: "trace-1",
    type,
    name: "step",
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
  ])("when its attributes hold %s", (_what, params) => {
    /** @scenario "A step that names its tool is a tool call whatever its type" */
    it("shows the text to a viewer who cannot see tool calls", () => {
      const shown = applyTraceProtections(traceOf({ type: "llm", params }), outsider);

      expect(shown.spans?.[0]?.output).toEqual({ type: "text", value: SECRET });
      expect(shown.output).toEqual({ value: SECRET });
    });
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
