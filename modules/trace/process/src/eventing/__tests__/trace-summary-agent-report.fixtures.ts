import type { NormalizedSpan, TraceSummaryData } from "@langwatch/trace-contract";

import { TraceSummaryFoldProjection } from "../trace-summary.projection.ts";
import {
  createInitState,
  createTestRuntime,
  createTestSpan,
} from "./trace-summary-test.fixtures.ts";

export const runtime = createTestRuntime();
const REPORT = { "langwatch.reserved.usage_report": "true" };

export function chat({
  id,
  parent,
  input,
  output,
  attributes = {},
}: {
  id: string;
  parent: string;
  input: number;
  output: number;
  attributes?: Record<string, string | number>;
}) {
  return createTestSpan({
    id,
    parentSpanId: parent,
    name: "chat gpt-5-mini",
    spanAttributes: {
      "gen_ai.operation.name": "chat",
      "gen_ai.request.model": "gpt-5-mini",
      "gen_ai.response.model": "gpt-5-mini",
      "gen_ai.usage.input_tokens": input,
      "gen_ai.usage.output_tokens": output,
      ...attributes,
    },
  });
}

export function agent({
  id,
  parent,
  input,
  output,
  attributes = {},
}: {
  id: string;
  parent: string | null;
  input: number;
  output: number;
  attributes?: Record<string, string | number>;
}) {
  return createTestSpan({
    id,
    parentSpanId: parent,
    name: "invoke_agent gpt-5-mini",
    spanAttributes: {
      "gen_ai.operation.name": "invoke_agent",
      "gen_ai.request.model": "gpt-5-mini",
      "gen_ai.usage.input_tokens": input,
      "gen_ai.usage.output_tokens": output,
      ...REPORT,
      ...attributes,
    },
  });
}

export const step = createTestSpan({
  id: "step",
  parentSpanId: "agent",
  name: "step 1",
  spanAttributes: { "gen_ai.operation.name": "agent_step" },
});

export function fold(spans: NormalizedSpan[]): TraceSummaryData {
  return spans.reduce(
    (state, span) => TraceSummaryFoldProjection.applySpanToSummary({ state, span, runtime }),
    createInitState(),
  );
}

export function totals(state: TraceSummaryData) {
  return {
    prompt: state.totalPromptTokenCount,
    completion: state.totalCompletionTokenCount,
    cost: state.totalCost,
  };
}
