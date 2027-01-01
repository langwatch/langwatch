import { describe, expect, it } from "vitest";

import {
  accumulateSpanTokens,
  NormalizedSpanKind,
  NormalizedStatusCode,
  type NormalizedSpan,
  type SpanTokenAccumulationState,
} from "../../../index.ts";

function span({
  id,
  report,
  input = report ? 2 : 1,
  output = report ? 2 : 1,
  attributes = {},
}: {
  id: string;
  report: boolean;
  input?: number;
  output?: number;
  attributes?: Record<string, string | number>;
}): NormalizedSpan {
  return {
    id,
    traceId: "trace-1",
    spanId: id,
    tenantId: "tenant-1",
    parentSpanId: null,
    parentTraceId: null,
    parentIsRemote: null,
    sampled: true,
    startTimeUnixMs: 1000,
    endTimeUnixMs: 2000,
    durationMs: 1000,
    name: report ? "invoke_agent" : "chat",
    kind: NormalizedSpanKind.INTERNAL,
    resourceAttributes: {},
    spanAttributes: {
      "gen_ai.request.model": "gpt-5-mini",
      "gen_ai.usage.input_tokens": input,
      "gen_ai.usage.output_tokens": output,
      ...(report ? { "langwatch.reserved.usage_report": "true" } : {}),
      ...attributes,
    },
    events: [],
    links: [],
    statusMessage: null,
    statusCode: NormalizedStatusCode.UNSET,
    instrumentationScope: { name: "test", version: null },
    droppedAttributesCount: 0 as const,
    droppedEventsCount: 0 as const,
    droppedLinksCount: 0 as const,
    cost: null,
    nonBilledCost: null,
  };
}

const emptyState: SpanTokenAccumulationState = {
  totalPromptTokenCount: null,
  totalCompletionTokenCount: null,
  totalCost: null,
  nonBilledCost: null,
  unpricedSpanCount: 0,
  unpricedModels: [],
  tokensEstimated: false,
  timeToFirstTokenMs: null,
  timeToLastTokenMs: null,
  attributes: {},
};

type Folded = SpanTokenAccumulationState;

function foldCosts(spans: { span: NormalizedSpan; cost: number }[]): number | null {
  return foldAll(spans).totalCost;
}

function foldAll(
  spans: { span: NormalizedSpan; cost: number }[],
  start: Folded = emptyState,
): Folded {
  let state = start;
  for (const { span: next, cost } of spans) {
    const folded = accumulateSpanTokens({
      state,
      span: next,
      spanCost: cost,
      spanUnpriced: false,
      totalDurationMs: 1000,
    });
    state = {
      ...state,
      ...folded,
      attributes: { ...state.attributes, ...folded.usageAttributes },
    };
  }
  return state;
}

/** What a worker without the report rule adds: the span's tokens and cost onto the total. */
function oldWorkerAdds(
  state: Folded,
  { input, output, cost }: { input: number; output: number; cost: number },
): Folded {
  return {
    ...state,
    totalPromptTokenCount: (state.totalPromptTokenCount ?? 0) + input,
    totalCompletionTokenCount: (state.totalCompletionTokenCount ?? 0) + output,
    totalCost: (state.totalCost ?? 0) + cost,
  };
}

describe("accumulateSpanTokens with an agent report and sub-micro-dollar costs", () => {
  const call1 = { span: span({ id: "chat-1", report: false }), cost: 0.0000006 };
  const call2 = { span: span({ id: "chat-2", report: false }), cost: 0.0000006 };
  const report = { span: span({ id: "agent", report: true }), cost: 0.0000012 };

  /** @scenario "The total does not depend on the order spans arrive in" */
  it("rounds cost the same whether the report comes first or last", () => {
    expect(foldCosts([report, call1, call2])).toBe(foldCosts([call1, call2, report]));
    expect(foldCosts([call1, report, call2])).toBe(foldCosts([call1, call2, report]));
  });
});

describe("accumulateSpanTokens choosing calls or reports", () => {
  describe("given an agent whose calls use a cheap and an expensive model", () => {
    // The agent span is priced at one model over the summed tokens; the calls at their own.
    const cheap = {
      span: span({ id: "nano", report: false, input: 50, output: 10 }),
      cost: 0.0001,
    };
    const pricey = { span: span({ id: "big", report: false, input: 50, output: 10 }), cost: 0.006 };
    const agent = { span: span({ id: "agent", report: true, input: 100, output: 20 }), cost: 0.12 };

    /** @scenario "Calls and reports with the same tokens count the calls' tokens and cost" */
    it("takes the calls' tokens and cost, in every order", () => {
      for (const order of [
        [agent, cheap, pricey],
        [cheap, agent, pricey],
        [cheap, pricey, agent],
      ]) {
        const state = foldAll(order);
        expect(state.totalPromptTokenCount).toBe(100);
        expect(state.totalCompletionTokenCount).toBe(20);
        expect(state.totalCost).toBe(0.0061);
      }
    });
  });

  describe("given an agent that reports more tokens than its traced calls", () => {
    const call = { span: span({ id: "chat", report: false, input: 60, output: 10 }), cost: 0.006 };

    /** @scenario "A report with more tokens than the calls counts the report's tokens and cost" */
    it("takes the report's tokens and our price for them, never the calls' cost", () => {
      const agent = {
        span: span({ id: "agent", report: true, input: 100, output: 5 }),
        cost: 0.009,
      };
      const state = foldAll([call, agent]);

      expect(state.totalPromptTokenCount).toBe(100);
      expect(state.totalCompletionTokenCount).toBe(5);
      expect(state.totalCost).toBe(0.009);
    });

    it("takes a cost the framework sent on the report when the report wins", () => {
      const sent = {
        span: span({
          id: "agent",
          report: true,
          input: 100,
          output: 5,
          attributes: { "langwatch.span.cost": 0.004 },
        }),
        cost: 0.004,
      };

      expect(foldAll([sent, call]).totalCost).toBe(0.004);
    });

    it("ignores a cost the framework sent on a report the calls outweigh", () => {
      const sent = {
        span: span({
          id: "agent",
          report: true,
          input: 30,
          output: 5,
          attributes: { "langwatch.span.cost": 0.5 },
        }),
        cost: 0.5,
      };

      expect(foldAll([sent, call]).totalCost).toBe(0.006);
    });
  });

  describe("given a worker without the report rule folding spans in the middle", () => {
    /** @scenario "A trace an older worker added to keeps every call it counted" */
    it("keeps what the older worker added and never goes down", () => {
      const call = (id: string, input: number) => ({
        span: span({ id, report: false, input, output: 0 }),
        cost: input / 1000,
      });
      const agent = { span: span({ id: "agent", report: true, input: 100, output: 0 }), cost: 0.1 };
      const before = foldAll([call("c1", 50), agent]);
      expect(before.totalPromptTokenCount).toBe(100);

      const old = oldWorkerAdds(oldWorkerAdds(before, { input: 50, output: 0, cost: 0.05 }), {
        input: 50,
        output: 0,
        cost: 0.05,
      });
      const after = foldAll([call("c4", 10)], old);

      expect(after.totalPromptTokenCount).toBeGreaterThanOrEqual(old.totalPromptTokenCount ?? 0);
      // The older worker's 100 is kept on both sides; the report still covers the new call.
      expect(after.totalPromptTokenCount).toBe(200);
      expect(after.totalCost).toBe(0.2);
    });
  });
});

describe("accumulateSpanTokens when only one side splits out cached tokens", () => {
  // The chat span counts 400 fresh input tokens and 600 cached; the agent span says 1,000 input.
  const chat = {
    span: span({
      id: "chat",
      report: false,
      input: 400,
      output: 10,
      attributes: { "gen_ai.usage.cache_read.input_tokens": 600 },
    }),
    cost: 0.002,
  };
  const agent = { span: span({ id: "agent", report: true, input: 1000, output: 10 }), cost: 0.004 };

  /** @scenario "The total does not depend on the order spans arrive in" */
  it("counts cached tokens in the choice and ends the same in either order", () => {
    for (const order of [
      [chat, agent],
      [agent, chat],
    ]) {
      const state = foldAll(order);
      expect(state.totalPromptTokenCount).toBe(400);
      expect(state.totalCost).toBe(0.002);
      expect(state.attributes["langwatch.reserved.cache_read_tokens"]).toBe("600");
    }
  });
});
