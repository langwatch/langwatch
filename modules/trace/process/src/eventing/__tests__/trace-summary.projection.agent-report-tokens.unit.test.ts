import { createTenantId } from "@langwatch/eventing";
import {
  foldSpanIntoTraceAnalytics,
  LOG_CONTRIBUTED_EVENT_TYPE,
  LOG_CONTRIBUTED_EVENT_VERSION_LATEST,
  type LogContributedEvent,
  type NormalizedSpan,
  type TraceSummaryData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { TraceCanonicalisationService } from "../../features/derivation/services/trace-canonicalisation.service.ts";
import { TraceAnalyticsFoldProjection } from "../trace-derived.projection.ts";
import { TraceSummaryFoldProjection } from "../trace-summary.projection.ts";
import {
  createInitState,
  createTestRuntime,
  createTestSpan,
} from "./trace-summary-test.fixtures.ts";

const runtime = createTestRuntime();
const REPORT = { "langwatch.reserved.usage_report": "true" };

function chat({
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

function agent({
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

const step = createTestSpan({
  id: "step",
  parentSpanId: "agent",
  name: "step 1",
  spanAttributes: { "gen_ai.operation.name": "agent_step" },
});

function fold(spans: NormalizedSpan[]): TraceSummaryData {
  return spans.reduce(
    (state, span) => TraceSummaryFoldProjection.applySpanToSummary({ state, span, runtime }),
    createInitState(),
  );
}

function totals(state: TraceSummaryData) {
  return {
    prompt: state.totalPromptTokenCount,
    completion: state.totalCompletionTokenCount,
    cost: state.totalCost,
  };
}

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
          const prompt = state.totalPromptTokenCount ?? 0;
          expect(prompt).toBeGreaterThanOrEqual(previous);
          previous = prompt;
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

  describe("given a log that lifts usage after an agent report", () => {
    const canonicalisation = TraceCanonicalisationService.create();
    const store = { store: async () => {}, get: async () => ({ kind: "empty" as const }) };
    const log: LogContributedEvent = {
      id: "evt-log",
      type: LOG_CONTRIBUTED_EVENT_TYPE,
      version: LOG_CONTRIBUTED_EVENT_VERSION_LATEST,
      aggregateType: "trace",
      aggregateId: "trace-1",
      tenantId: createTenantId("tenant-1"),
      createdAt: 1_793_000_000_000,
      occurredAt: 1_793_000_000_000,
      data: {
        recordId: "1".padStart(64, "0"),
        traceId: "trace-1",
        spanId: "1122334455667788",
        timeUnixMs: 1_793_000_000_000,
        severityNumber: 9,
        severityText: "INFO",
        providerKind: "grok",
        scopeName: "ai.example",
        correlationSource: "wire",
        input: null,
        output: null,
        liftedAttributes: { "langwatch.input_tokens": "5", "langwatch.output_tokens": "2" },
        nonBillable: false,
        piiRedactionLevel: "DISABLED",
      },
      metadata: {},
    };
    const laterChat = chat({ id: "chat", parent: "agent", input: 8, output: 35 });

    /** @scenario "Usage lifted from a log still counts once the trace holds an agent report" */
    it("keeps the log's tokens in the summary when a later span folds", () => {
      const summary = TraceSummaryFoldProjection.create({
        store,
        traceCanonicalisation: canonicalisation,
        runtime,
      });
      const afterLog = summary.handleTraceLogContributed(log, fold([aiSdk7Agent]));
      const state = TraceSummaryFoldProjection.applySpanToSummary({
        state: afterLog,
        span: laterChat,
        runtime,
      });

      expect(totals(state)).toMatchObject({ prompt: 13, completion: 37 });
    });

    it("keeps the log's tokens in the analytics fold when a later span folds", () => {
      const analytics = TraceAnalyticsFoldProjection.create({
        store,
        traceCanonicalisation: canonicalisation,
        runtime,
      });
      const foldSpan = (state: TraceSummaryData, span: NormalizedSpan) =>
        foldSpanIntoTraceAnalytics({
          state,
          span,
          spanCost: runtime.spanCost.estimateAccumulatedSpanCost(span),
          spanUnpriced: false,
        });
      const afterAgent = foldSpan(createInitState(), aiSdk7Agent);
      const afterLog = analytics.handleTraceLogContributed(log, {
        ...analytics.init(),
        totalPromptTokenCount: afterAgent.totalPromptTokenCount,
        totalCompletionTokenCount: afterAgent.totalCompletionTokenCount,
        totalCost: afterAgent.totalCost,
        attributes: afterAgent.attributes,
      });
      const state = foldSpan({ ...createInitState(), ...afterLog }, laterChat);

      expect(totals(state)).toMatchObject({ prompt: 13, completion: 37 });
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
