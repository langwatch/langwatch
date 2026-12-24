import {
  canonicaliseSpanAttributes,
  orderedSpanCanonicalisers,
} from "@langwatch/span-normalisation";
import { describe, expect, it } from "vitest";

import { isToolContentKey, isToolSpan } from "../tool-span-content.rules.ts";

/**
 * Spec: modules/data-privacy/specs/span-content-drop.feature
 */

type Signal = { name?: string; scope?: string; attributes: Record<string, string> };

const canonicalisers = orderedSpanCanonicalisers({
  codexScopes: { isCodexScope: () => false, execScope: "codex_exec" },
});

/** Strands' own scope, which its spans always arrive under beside their `gen_ai.system`. */
const STRANDS_SCOPE = "strands.telemetry.tracer";

function canonicalType({ name = "step", scope = "test", attributes }: Signal): unknown {
  return canonicaliseSpanAttributes({
    canonicalisers,
    spanAttributes: { ...attributes },
    events: [],
    span: {
      name,
      kind: 1,
      instrumentationScope: { name: scope, version: null },
      statusMessage: null,
      statusCode: null,
      parentSpanId: "parent-1",
    },
  }).attributes["langwatch.span.type"];
}

function typedAsTool({ name = "step", attributes }: Signal): boolean {
  return isToolSpan({
    name,
    attributes: Object.entries(attributes).map(([key, stringValue]) => ({
      key,
      value: { stringValue },
    })),
  });
}

const TOOL_SIGNALS: Signal[] = [
  { attributes: { "langwatch.span.type": "tool" } },
  { attributes: { type: "tool" } },
  { attributes: { "langwatch.type": "tool" } },
  { attributes: { "openinference.span.kind": "TOOL" } },
  { attributes: { "openinference.span.kind": "tool" } },
  { attributes: { "traceloop.span.kind": "tool" } },
  { attributes: { "gen_ai.operation.name": "execute_tool" } },
  { attributes: { "gen_ai.operation.name": "tool" } },
  { attributes: { "operation.name": "ai.toolCall" } },
  { attributes: { "ai.toolCall.name": "search" } },
  { name: "ai.toolCall", attributes: { "ai.toolCall.name": "search" } },
  { attributes: { "mastra.span.type": "tool_call" } },
  { attributes: { "mastra.span.type": "mcp_tool_call" } },
  { name: "pi.harness.tool", attributes: {} },
  { name: "claude_code.tool", attributes: {} },
  { attributes: { "langwatch.span.type": "chain", "openinference.span.kind": "TOOL" } },
  { attributes: { type: "chain", "gen_ai.operation.name": "execute_tool" } },
  { attributes: { "openinference.span.kind": "CHAIN", "gen_ai.operation.name": "execute_tool" } },
  {
    name: "ai.toolCall",
    attributes: { "langwatch.span.type": "llm", "ai.toolCall.name": "search" },
  },
  {
    scope: STRANDS_SCOPE,
    attributes: {
      "langwatch.span.type": "agent",
      "gen_ai.system": "strands-agents",
      "gen_ai.operation.name": "execute_tool",
    },
  },
];

const OTHER_SIGNALS: Signal[] = [
  { attributes: {} },
  { attributes: { "langwatch.span.type": "llm", "gen_ai.operation.name": "execute_tool" } },
  { attributes: { "langwatch.span.type": "agent", "openinference.span.kind": "TOOL" } },
  { attributes: { "langwatch.span.type": "agent", "mastra.span.type": "tool_call" } },
  { attributes: { "langwatch.span.type": "llm", "ai.toolCall.name": "search" } },
  { name: "claude_code.tool", attributes: { "langwatch.span.type": "span" } },
  { attributes: { "langwatch.span.type": "chain", "gen_ai.operation.name": "execute_tool" } },
  { attributes: { "langwatch.span.type": "guardrail", "ai.toolCall.name": "search" } },
  { attributes: { "langwatch.span.type": "module", "traceloop.span.kind": "tool" } },
  { attributes: { "langwatch.span.type": "chain", "mastra.span.type": "tool_call" } },
  { attributes: { "langwatch.span.type": "chain", type: "tool" } },
  { name: "pi.harness.tool", attributes: { "langwatch.span.type": "chain" } },
  { attributes: { "langwatch.span.type": "", "gen_ai.operation.name": "execute_tool" } },
  { attributes: { "openinference.span.kind": "LLM", "gen_ai.operation.name": "execute_tool" } },
  { attributes: { "traceloop.span.kind": "agent", "openinference.span.kind": "TOOL" } },
  { attributes: { "mastra.span.type": "agent_run" } },
  { attributes: { "gen_ai.operation.name": "chat" } },
  {
    scope: STRANDS_SCOPE,
    attributes: {
      "langwatch.span.type": "tool",
      "gen_ai.system": "strands-agents",
      "gen_ai.operation.name": "chat",
    },
  },
  { name: "claude_code.tool.execution", attributes: {} },
];

describe("isToolSpan()", () => {
  describe("given each signal an SDK uses to mark a step's type", () => {
    describe("when the drop and trace canonicalisation read it", () => {
      /** @scenario The drop and trace canonicalisation agree on what a tool step is */
      it("calls the same spans tool steps", () => {
        for (const signal of TOOL_SIGNALS) {
          const label = JSON.stringify(signal);
          expect(canonicalType(signal), label).toBe("tool");
          expect(typedAsTool(signal), label).toBe(true);
        }
        for (const signal of OTHER_SIGNALS) {
          const label = JSON.stringify(signal);
          expect(canonicalType(signal), label).not.toBe("tool");
          expect(typedAsTool(signal), label).toBe(false);
        }
      });
    });
  });
});

describe("isToolContentKey()", () => {
  describe("given a tool step", () => {
    describe("when a key identifies or measures the step", () => {
      it("keeps the key", () => {
        const kept = [
          "gen_ai.tool.name",
          "gen_ai.tool.call.id",
          "gen_ai.tool.definitions",
          "gen_ai.prompt.name",
          "gen_ai.usage.input_tokens",
          "ai.toolCall.name",
          "ai.toolCall.id",
          "tool.name",
          "tool_name",
          "input.mime_type",
          "output.mime_type",
          "langwatch.span.type",
          "langwatch.span.cost",
          "llm.token_count.prompt",
        ];

        expect(kept.filter((key) => isToolContentKey({ key, onToolSpan: true }))).toEqual([]);
      });
    });
  });
});
