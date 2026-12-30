import { foldSpanIntoTraceAnalytics } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { TraceSummaryFoldProjection } from "../trace-summary.projection.ts";
import { agent, chat, fold, runtime, step, totals } from "./trace-summary-agent-report.fixtures.ts";
import { createInitState, createTestSpan } from "./trace-summary-test.fixtures.ts";

function permutations<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
      item,
      ...rest,
    ]),
  );
}

describe("applySpanToSummary with agent usage reports", () => {
  const aiSdk7Chat = chat({ id: "chat", parent: "step", input: 8, output: 35 });
  const aiSdk7Agent = agent({ id: "agent", parent: null, input: 8, output: 35 });
  const chatOnly = totals(fold([aiSdk7Chat]));

  describe("given an AI SDK 7 trace whose agent span repeats its chat span", () => {
    /** @scenario "An agent span whose model calls carry the tokens is counted once" */
    it("counts the tokens and cost once, with the agent first or last", () => {
      expect(totals(fold([aiSdk7Agent, step, aiSdk7Chat]))).toEqual({
        ...chatOnly,
        prompt: 8,
        completion: 35,
      });
      expect(totals(fold([aiSdk7Chat, step, aiSdk7Agent]))).toEqual(chatOnly);
    });

    /** @scenario "The total does not depend on the order spans arrive in" */
    it("ends the same in every order and never drops on the way", () => {
      const cache = {
        "gen_ai.usage.cache_read.input_tokens": 4,
        "gen_ai.usage.reasoning_tokens": 6,
      };
      const spans = [
        agent({ id: "agent", parent: null, input: 8, output: 35, attributes: cache }),
        step,
        chat({ id: "chat", parent: "step", input: 8, output: 35, attributes: cache }),
      ];
      const ends = permutations(spans).map((order) => {
        let state = createInitState();
        let previous = 0;
        for (const span of order) {
          state = TraceSummaryFoldProjection.applySpanToSummary({ state, span, runtime });
          const tokens =
            (state.totalPromptTokenCount ?? 0) + (state.totalCompletionTokenCount ?? 0);
          expect(tokens).toBeGreaterThanOrEqual(previous);
          previous = tokens;
        }
        return {
          ...totals(state),
          cache: state.attributes["langwatch.reserved.cache_read_tokens"],
          reasoning: state.attributes["langwatch.reserved.reasoning_tokens"],
        };
      });

      expect(ends[0]).toMatchObject({ prompt: 8, completion: 35, cache: "4", reasoning: "6" });
      for (const end of ends) expect(end).toEqual(ends[0]);
    });
  });

  describe("given a trace whose only span with tokens is an agent span", () => {
    /** @scenario "An agent span that is the only one with tokens keeps counting" */
    it("counts the agent span's tokens", () => {
      expect(totals(fold([aiSdk7Agent]))).toMatchObject({ prompt: 8, completion: 35 });
      expect(fold([aiSdk7Agent]).totalCost).toBeGreaterThan(0);
    });
  });

  describe("given an agent that reports more than its traced calls", () => {
    /** @scenario "An agent reporting more than its traced calls counts what it reports" */
    it("counts what the agent reports", () => {
      const state = fold([
        agent({ id: "agent", parent: null, input: 1000, output: 100 }),
        chat({ id: "chat-1", parent: "agent", input: 600, output: 60 }),
      ]);

      expect(state.totalPromptTokenCount).toBe(1000);
      expect(state.totalCompletionTokenCount).toBe(100);
    });
  });

  describe("given an outer agent that calls an inner agent as a tool", () => {
    /** @scenario "Nested agents report only their own calls and are counted once" */
    it("counts the three model calls once", () => {
      const state = fold([
        chat({ id: "chat-1", parent: "outer", input: 9, output: 3 }),
        chat({ id: "chat-2", parent: "inner", input: 9, output: 3 }),
        agent({ id: "inner", parent: "tool", input: 9, output: 3 }),
        chat({ id: "chat-3", parent: "outer", input: 9, output: 3 }),
        agent({ id: "outer", parent: null, input: 18, output: 6 }),
      ]);

      expect(state.totalPromptTokenCount).toBe(27);
      expect(state.totalCompletionTokenCount).toBe(9);
    });
  });

  describe("given an agent with untraced calls beside an unrelated traced call", () => {
    /** @scenario "An agent with untraced calls beside unrelated traced calls counts the larger" */
    it("counts the larger of the two, the stated limit", () => {
      const state = fold([
        agent({ id: "agent", parent: "root", input: 1000, output: 10 }),
        chat({ id: "chat", parent: "root", input: 200, output: 2 }),
      ]);

      expect(state.totalPromptTokenCount).toBe(1000);
    });
  });

  describe("given a trace with no agent report", () => {
    /** @scenario "A trace with no agent report folds exactly as before" */
    it("sums its spans and writes no usage sum attributes", () => {
      const state = fold([
        chat({ id: "chat-1", parent: "root", input: 8, output: 35 }),
        chat({ id: "chat-2", parent: "root", input: 8, output: 35 }),
      ]);

      expect(state.totalPromptTokenCount).toBe(16);
      expect(state.totalCompletionTokenCount).toBe(70);
      expect(
        Object.keys(state.attributes).filter((key) => key.startsWith("langwatch.reserved.usage_")),
      ).toEqual([]);
    });
  });

  describe("given the slim analytics fold", () => {
    it("gives the same totals as the summary fold", () => {
      const spans = [aiSdk7Agent, step, aiSdk7Chat];
      const analytics = spans.reduce(
        (state, span) =>
          foldSpanIntoTraceAnalytics({
            state,
            span,
            spanCost: runtime.spanCost.estimateAccumulatedSpanCost(span),
            spanUnpriced: false,
          }),
        createInitState(),
      );

      expect(totals(analytics)).toEqual(totals(fold(spans)));
    });
  });

  describe("given an AG2 chat span and its usage record marked as a copy", () => {
    /** @scenario "AG2 usage records are copies of their chat spans" */
    it("counts the chat span only", () => {
      const record = createTestSpan({
        id: "record",
        parentSpanId: "agent",
        name: "record_usage",
        spanAttributes: {
          "ag2.span.type": "usage",
          "gen_ai.request.model": "gpt-5-mini",
          "gen_ai.usage.input_tokens": 15,
          "gen_ai.usage.output_tokens": 44,
          "langwatch.reserved.skip_token_accumulation": "true",
        },
      });
      const state = fold([chat({ id: "chat", parent: "agent", input: 15, output: 44 }), record]);

      expect(totals(state)).toMatchObject({ prompt: 15, completion: 44 });
    });
  });

  describe("given a span past the processed-span cap", () => {
    it("folds its usage with the same rule", () => {
      const state = [aiSdk7Chat, aiSdk7Agent].reduce(
        (current, span) =>
          TraceSummaryFoldProjection.applySpanUsageToSummary({ state: current, span, runtime }),
        createInitState(),
      );

      expect(totals(state)).toEqual(chatOnly);
    });
  });
});
