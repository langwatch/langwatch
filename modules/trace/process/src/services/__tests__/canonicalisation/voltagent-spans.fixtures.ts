/**
 * VoltAgent spans as @voltagent/core 2.11.1 sends them, captured from a local fake model
 * endpoint, and the helpers that normalise and fold them.
 * @see modules/trace/specs/voltagent-spans.feature
 */
import type { NormalizedSpan, TraceSummaryData } from "@langwatch/trace-contract";

import {
  createInitState,
  createTestRuntime,
  createTestSpan,
} from "../../../eventing/__tests__/trace-summary-test.fixtures.ts";
import { TraceSummaryFoldProjection } from "../../../eventing/trace-summary.projection.ts";
import { canonicalisation, makeStubSpan } from "./test-helpers.ts";

export const SCOPE = { name: "@voltagent/core", version: null };
export const COMMON = {
  "conversation.id": "conversation-acme-1",
  "entity.id": "weather-agent",
  "entity.name": "weather-agent",
  "entity.type": "agent",
  "operation.id": "95b179b6-62bf-49ce-a64c-16a764b646dd",
  "user.id": "user-1",
};
export const MESSAGES =
  '[{"role":"system","content":"You answer questions about the weather."},' +
  '{"role":"user","content":[{"type":"text","text":"What is the weather in Amsterdam?"}]}]';

export const LLM_SPAN = {
  ...COMMON,
  "span.type": "llm",
  "llm.model": "gpt-5-mini",
  "llm.messages": MESSAGES,
  "llm.operation": "generateText",
  "llm.usage.prompt_tokens": 9,
  "llm.usage.completion_tokens": 3,
  "llm.usage.total_tokens": 12,
};

export const AGENT_SPAN = {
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

export function canonicalise({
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

const runtime = createTestRuntime();

/** One span to normalise and fold: its id, parent, name, scope and attributes as sent. */
export interface SentSpan {
  id: string;
  parent: string | null;
  name: string;
  attributes: Record<string, string | number>;
  scope?: { name: string; version: string | null };
}

/** Normalises the spans as sent and folds them into one trace, in the given order. */
export function foldTrace(spans: SentSpan[]): TraceSummaryData {
  const normalised: NormalizedSpan[] = spans.map((sent) =>
    createTestSpan({
      id: sent.id,
      parentSpanId: sent.parent,
      name: sent.name,
      spanAttributes: canonicalise({
        name: sent.name,
        spanAttributes: sent.attributes,
        parentSpanId: sent.parent,
        ...(sent.scope ? { scope: sent.scope } : {}),
      }),
    }),
  );
  return normalised.reduce(
    (state, span) => TraceSummaryFoldProjection.applySpanToSummary({ state, span, runtime }),
    createInitState(),
  );
}
