/**
 * VoltAgent spans as @voltagent/core 2.11.1 sends them: a run of two model calls (a tool call
 * and the answer), captured from a local fake model endpoint.
 * @see modules/trace/specs/voltagent-spans.feature
 */
import { describe, expect, it } from "vitest";

import {
  createInitState,
  createTestRuntime,
  createTestSpan,
} from "../../../eventing/__tests__/trace-summary-test.fixtures.ts";
import { TraceSummaryFoldProjection } from "../../../eventing/trace-summary.projection.ts";
import { canonicalisation, makeStubSpan } from "./test-helpers.ts";

const SCOPE = { name: "@voltagent/core", version: null };
const COMMON = {
  "conversation.id": "conversation-acme-1",
  "entity.id": "weather-agent",
  "entity.name": "weather-agent",
  "entity.type": "agent",
  "operation.id": "95b179b6-62bf-49ce-a64c-16a764b646dd",
  "user.id": "user-1",
};
const MESSAGES =
  '[{"role":"system","content":"You answer questions about the weather."},' +
  '{"role":"user","content":[{"type":"text","text":"What is the weather in Amsterdam?"}]}]';

const LLM_SPAN = {
  ...COMMON,
  "span.type": "llm",
  "llm.model": "gpt-5-mini",
  "llm.messages": MESSAGES,
  "llm.operation": "generateText",
  "llm.usage.prompt_tokens": 9,
  "llm.usage.completion_tokens": 3,
  "llm.usage.total_tokens": 12,
};

const AGENT_SPAN = {
  ...COMMON,
  "ai.model.name": "gpt-5-mini",
  "agent.messages": MESSAGES,
  "agent.state": "completed",
  input: "What is the weather in Amsterdam?",
  output: "It is sunny in Amsterdam.",
  "usage.cached_tokens": 0,
  "usage.prompt_tokens": 18,
  "usage.completion_tokens": 6,
  "usage.reasoning_tokens": 0,
  "usage.total_tokens": 24,
  "voltagent.conversation_id": "conversation-acme-1",
};

function canonicalise({
  name,
  spanAttributes,
  scope = SCOPE,
  parentSpanId = "agent",
}: {
  name: string;
  spanAttributes: Record<string, string | number>;
  scope?: { name: string; version: string | null };
  parentSpanId?: string | null;
}): Record<string, unknown> {
  return canonicalisation.canonicalizeSpanAttributes({
    spanAttributes,
    events: [],
    span: makeStubSpan({ name, kind: "INTERNAL", instrumentationScope: scope, parentSpanId }),
  }).attributes;
}

const llm = canonicalise({ name: "llm:generateText", spanAttributes: LLM_SPAN });
const agent = canonicalise({
  name: "weather-agent",
  spanAttributes: AGENT_SPAN,
  parentSpanId: null,
});

describe("VoltAgent spans", () => {
  describe("given a VoltAgent llm span", () => {
    /** @scenario "A VoltAgent model span shows its model, tokens and messages" */
    it("reads its type, model, tokens and input messages", () => {
      expect(llm).toMatchObject({
        "langwatch.span.type": "llm",
        "gen_ai.request.model": "gpt-5-mini",
        "gen_ai.usage.input_tokens": 9,
        "gen_ai.usage.output_tokens": 3,
      });
      expect(llm["gen_ai.input.messages"]).toEqual(
        expect.arrayContaining([expect.objectContaining({ role: "user" })]),
      );
    });
  });

  describe("given a VoltAgent agent span", () => {
    /** @scenario "A VoltAgent agent span reports the usage of its whole run" */
    it("reads it as an agent invocation that reports its calls' usage", () => {
      expect(agent).toMatchObject({
        "langwatch.span.type": "agent",
        "gen_ai.operation.name": "invoke_agent",
        "gen_ai.request.model": "gpt-5-mini",
        "gen_ai.usage.input_tokens": 18,
        "gen_ai.usage.output_tokens": 6,
        "langwatch.reserved.usage_report": "true",
      });
    });
  });

  describe("given a VoltAgent run folded into a trace", () => {
    const runtime = createTestRuntime();
    const spans = [
      createTestSpan({ id: "agent", name: "weather-agent", spanAttributes: agent }),
      createTestSpan({
        id: "llm",
        parentSpanId: "agent",
        name: "llm:generateText",
        spanAttributes: llm,
      }),
    ];
    const fold = (order: typeof spans) =>
      order.reduce(
        (state, span) => TraceSummaryFoldProjection.applySpanToSummary({ state, span, runtime }),
        createInitState(),
      );

    /** @scenario "A VoltAgent trace counts the run's tokens and cost once" */
    it("shows the run's tokens, its model and a cost, in either order", () => {
      for (const order of [spans, [...spans].reverse()]) {
        const state = fold(order);
        expect(state.totalPromptTokenCount).toBe(18);
        expect(state.totalCompletionTokenCount).toBe(6);
        expect(state.models).toContain("gpt-5-mini");
        expect(state.totalCost).toBeGreaterThan(0);
      }
    });
  });

  describe("given VoltAgent spans with a conversation id", () => {
    /** @scenario "A VoltAgent trace shows its conversation" */
    it("carries it as the conversation id", () => {
      expect(llm["gen_ai.conversation.id"]).toBe("conversation-acme-1");
      expect(agent["gen_ai.conversation.id"]).toBe("conversation-acme-1");
    });
  });

  describe("given a span from another instrumentation with VoltAgent-like names", () => {
    /** @scenario "Spans from other frameworks keep their own names" */
    it("leaves it alone", () => {
      const other = canonicalise({
        name: "llm",
        spanAttributes: { "llm.model": "gpt-5-mini", "llm.usage.prompt_tokens": 9 },
        scope: { name: "acme-tracer", version: null },
      });

      expect(other["gen_ai.request.model"]).toBeUndefined();
      expect(other["gen_ai.usage.input_tokens"]).toBeUndefined();
    });
  });
});
