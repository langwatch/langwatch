import { describe, expect, it } from "vitest";

import {
  accumulateSpanTokens,
  NormalizedSpanKind,
  NormalizedStatusCode,
  type NormalizedSpan,
  type SpanTokenAccumulationState,
} from "../../../index.ts";

function span({ id, report }: { id: string; report: boolean }): NormalizedSpan {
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
      "gen_ai.usage.input_tokens": report ? 2 : 1,
      "gen_ai.usage.output_tokens": report ? 2 : 1,
      ...(report ? { "langwatch.reserved.usage_report": "true" } : {}),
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

function foldCosts(spans: { span: NormalizedSpan; cost: number }[]): number | null {
  let state = emptyState;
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
  return state.totalCost;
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
