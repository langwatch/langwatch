/**
 * VoltAgent runs in the setups apps use: a renaming processor before the exporter, cached and
 * reasoning tokens, the AI SDK's own spans beside VoltAgent's, and a title call. Each run must
 * count what the same model calls count when sent as plain chat spans.
 * @see modules/trace/specs/voltagent-spans.feature
 */
import { describe, expect, it } from "vitest";

import {
  AGENT_SPAN,
  canonicalise,
  COMMON,
  foldTrace,
  LLM_SPAN,
  type SentSpan,
} from "./voltagent-spans.fixtures.ts";

function totals(spans: SentSpan[]) {
  const state = foldTrace(spans);
  return {
    prompt: state.totalPromptTokenCount,
    completion: state.totalCompletionTokenCount,
    cost: state.totalCost,
    cacheRead: state.attributes["langwatch.reserved.cache_read_tokens"],
    reasoning: state.attributes["langwatch.reserved.reasoning_tokens"],
  };
}

/** Same tokens exactly; cost within rounding, since a run is priced on its summed tokens. */
function expectSameUsage(actual: ReturnType<typeof totals>, expected: ReturnType<typeof totals>) {
  expect({ ...actual, cost: 0 }).toEqual({ ...expected, cost: 0 });
  expect(actual.cost ?? 0).toBeCloseTo(expected.cost ?? 0, 5);
}

/** The same model call, sent as a plain OpenTelemetry GenAI chat span. */
function plainChat(id: string, usage: Record<string, number>): SentSpan {
  return {
    id,
    parent: null,
    name: "chat gpt-5-mini",
    scope: { name: "acme-genai", version: null },
    attributes: {
      "gen_ai.operation.name": "chat",
      "gen_ai.request.model": "gpt-5-mini",
      ...usage,
    },
  };
}

const agentSpan = (attributes: Record<string, string | number> = AGENT_SPAN): SentSpan => ({
  id: "agent",
  parent: null,
  name: "weather-agent",
  attributes,
});
const llmSpan = (id: string, attributes: Record<string, string | number> = LLM_SPAN): SentSpan => ({
  id,
  parent: "agent",
  name: "llm:generateText",
  attributes,
});

describe("VoltAgent runs in the setups apps use", () => {
  describe("given an app whose processor already renames VoltAgent's names", () => {
    // What the processor on the VoltAgent docs page writes before the exporter.
    const renamedAgent = agentSpan({
      ...AGENT_SPAN,
      "langwatch.span.type": "agent",
      "gen_ai.request.model": "gpt-5-mini",
      "gen_ai.usage.input_tokens": 18,
      "gen_ai.usage.output_tokens": 6,
    });
    const renamedLlm = llmSpan("llm", {
      ...LLM_SPAN,
      "langwatch.span.type": "llm",
      "gen_ai.input.messages": LLM_SPAN["llm.messages"],
    });

    /** @scenario "A VoltAgent app that already renames the names is counted once" */
    it("counts the run once, in either order", () => {
      const expected = totals([
        plainChat("c1", { "gen_ai.usage.input_tokens": 9, "gen_ai.usage.output_tokens": 3 }),
        plainChat("c2", { "gen_ai.usage.input_tokens": 9, "gen_ai.usage.output_tokens": 3 }),
      ]);

      expectSameUsage(totals([renamedAgent, renamedLlm]), expected);
      expectSameUsage(totals([renamedLlm, renamedAgent]), expected);
    });
  });

  describe("given a call with cached and reasoning tokens", () => {
    const usage = {
      "llm.usage.prompt_tokens": 2000,
      "llm.usage.completion_tokens": 40,
      "llm.usage.cached_tokens": 1500,
      "llm.usage.reasoning_tokens": 30,
    };
    const llm = llmSpan("llm", { ...LLM_SPAN, ...usage });
    const agent = agentSpan({
      ...AGENT_SPAN,
      "usage.prompt_tokens": 2000,
      "usage.completion_tokens": 40,
      "usage.cached_tokens": 1500,
      "usage.reasoning_tokens": 30,
    });

    /** @scenario "A VoltAgent model span shows its model, tokens and messages" */
    it("counts what the same call counts as a plain chat span", () => {
      const expected = totals([
        plainChat("c1", {
          "gen_ai.usage.input_tokens": 2000,
          "gen_ai.usage.output_tokens": 40,
          "gen_ai.usage.cache_read.input_tokens": 1500,
          "gen_ai.usage.reasoning_tokens": 30,
        }),
      ]);

      expectSameUsage(totals([agent, llm]), expected);
      expectSameUsage(totals([llm, agent]), expected);
      expect(canonicalise({ name: llm.name, spanAttributes: llm.attributes })).toMatchObject({
        "gen_ai.usage.cache_read.input_tokens": 1500,
        "gen_ai.usage.reasoning_tokens": 30,
      });
    });
  });

  describe("given the AI SDK's own spans next to VoltAgent's", () => {
    // VoltAgent passes experimental_telemetry on; an app's own tracer provider then sends these.
    const aiCall = (id: string): SentSpan => ({
      id,
      parent: "agent",
      name: "ai.generateText.doGenerate",
      scope: { name: "ai", version: null },
      attributes: {
        "ai.operationId": "ai.generateText.doGenerate",
        "ai.model.id": "gpt-5-mini",
        "ai.model.provider": "openai.chat",
        "ai.usage.promptTokens": 9,
        "ai.usage.completionTokens": 3,
        "gen_ai.request.model": "gpt-5-mini",
        "gen_ai.usage.input_tokens": 9,
        "gen_ai.usage.output_tokens": 3,
      },
    });

    /** @scenario "The AI SDK's own spans beside VoltAgent's count each model call once" */
    it("counts each model call once", () => {
      const expected = totals([aiCall("s1"), aiCall("s2")]);

      expectSameUsage(totals([agentSpan(), llmSpan("llm"), aiCall("s1"), aiCall("s2")]), expected);
      expectSameUsage(totals([aiCall("s1"), llmSpan("llm"), aiCall("s2"), agentSpan()]), expected);
    });
  });

  describe("given a run with a title call beside its two steps", () => {
    const title = llmSpan("title", {
      ...COMMON,
      "span.type": "llm",
      "llm.model": "gpt-5-mini",
      "llm.operation": "generateTitle",
      "llm.usage.prompt_tokens": 5,
      "llm.usage.completion_tokens": 2,
    });

    /** @scenario "A VoltAgent title call counts on top of its run" */
    it("counts the title call on top of the run", () => {
      const state = totals([agentSpan(), llmSpan("llm"), title]);

      expect(state.prompt).toBe(18 + 5);
      expect(state.completion).toBe(6 + 2);
    });
  });
});
