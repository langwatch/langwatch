/**
 * Past MAX_PROCESSED_SPANS the folds stop deriving IO and names but keep adding up usage.
 * @see specs/trace-processing/oversized-trace-lighter-processing.feature
 */
import {
  extractSpanCacheTokens,
  extractSpanTokenCounts,
  MAX_PROCESSED_SPANS,
  RESERVED_CACHE_CREATION_TOKENS,
  RESERVED_CACHE_READ_TOKENS,
  type SpanReceivedEvent,
  type TraceSummaryData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { TraceCanonicalisationService } from "../../features/derivation/services/trace-canonicalisation.service.ts";
import {
  TraceAnalyticsFoldProjection,
  type TraceAnalyticsData,
} from "../trace-derived.projection.ts";
import { TraceSummaryFoldProjection } from "../trace-summary.projection.ts";
import {
  createInitState,
  createSpanReceivedEvent,
  createTestRuntime,
} from "./trace-summary-test.fixtures.ts";

const TRACE_ID = "aaaa0000000000000000000000000042";
const MODEL = "claude-opus-4-7";
/** Folding 753 real spans twice is slow on a loaded runner; the default 5 s is too tight. */
const FOLD_TIMEOUT_MS = 60_000;
const runtime = createTestRuntime();
const noopFoldStore = { store: async () => {}, get: async () => ({ kind: "empty" as const }) };

const summaryFold = TraceSummaryFoldProjection.create({
  store: noopFoldStore,
  traceCanonicalisation: TraceCanonicalisationService.create(),
  runtime,
});
const analyticsFold = TraceAnalyticsFoldProjection.create({
  store: noopFoldStore,
  traceCanonicalisation: TraceCanonicalisationService.create(),
  runtime,
});

function spanId(index: number): string {
  return index.toString(16).padStart(16, "0");
}

function toolSpan(index: number): SpanReceivedEvent {
  return createSpanReceivedEvent({
    eventId: `evt-${index}`,
    traceId: TRACE_ID,
    spanId: spanId(index),
    parentSpanId: spanId(0),
    name: "claude_code.tool",
    attributes: { "langwatch.span.type": "tool" },
  });
}

function llmSpan({
  index,
  model = MODEL,
  cacheRead,
}: {
  index: number;
  model?: string;
  cacheRead: number;
}): SpanReceivedEvent {
  return createSpanReceivedEvent({
    eventId: `evt-${index}`,
    traceId: TRACE_ID,
    spanId: spanId(index),
    parentSpanId: spanId(0),
    name: "claude_code.llm_request",
    attributes: {
      "langwatch.span.type": "llm",
      "gen_ai.request.model": model,
      "gen_ai.usage.input_tokens": 12,
      "gen_ai.usage.output_tokens": 340,
      "gen_ai.usage.cache_read.input_tokens": cacheRead,
      "gen_ai.usage.cache_creation.input_tokens": 1_500,
    },
  });
}

/** Splits a total over `parts` whole numbers that add back up to it exactly. */
function split({ total, parts }: { total: number; parts: number }): number[] {
  const base = Math.floor(total / parts);
  const remainder = total - base * parts;
  return Array.from({ length: parts }, (_, i) => base + (i < remainder ? 1 : 0));
}

/** What each span contributes on its own, summed: the totals a fold with no cap would reach. */
function expectedUsage(events: SpanReceivedEvent[]) {
  let promptTokens = 0;
  let completionTokens = 0;
  let cacheRead = 0;
  let cacheCreation = 0;
  let cost = 0;
  for (const event of events) {
    const span = runtime.spanNormalization.normalizeSpanReceived({
      tenantId: event.tenantId,
      span: event.data.span,
      resource: event.data.resource,
      instrumentationScope: event.data.instrumentationScope,
    });
    const counts = extractSpanTokenCounts(span);
    const cache = extractSpanCacheTokens(span);
    promptTokens += counts.promptTokens;
    completionTokens += counts.completionTokens;
    cacheRead += cache.cacheReadTokens;
    cacheCreation += cache.cacheCreationTokens;
    cost += runtime.spanCost.estimateAccumulatedSpanCost(span);
  }
  return { promptTokens, completionTokens, cacheRead, cacheCreation, cost };
}

/**
 * The shape of a 753-span agent turn: 178 model calls carrying 22,119,470 cache-read
 * tokens, of which the first 118 (12,855,250 tokens) land inside the first 512 spans.
 */
function agentTurnEvents(): SpanReceivedEvent[] {
  const beforeCap = split({ total: 12_855_250, parts: 118 });
  const afterCap = split({ total: 22_119_470 - 12_855_250, parts: 60 });
  const events: SpanReceivedEvent[] = [];
  for (let i = 0; i < 394; i++) events.push(toolSpan(i + 1));
  beforeCap.forEach((cacheRead, i) => events.push(llmSpan({ index: 395 + i, cacheRead })));
  afterCap.forEach((cacheRead, i) => events.push(llmSpan({ index: 513 + i, cacheRead })));
  for (let i = 0; i < 181; i++) events.push(toolSpan(573 + i));
  return events;
}

function foldSummary(events: SpanReceivedEvent[], from: TraceSummaryData): TraceSummaryData {
  return events.reduce((state, event) => summaryFold.handleTraceSpanReceived(event, state), from);
}

function foldAnalytics(events: SpanReceivedEvent[]): TraceAnalyticsData {
  return events.reduce((state, event) => analyticsFold.handleTraceSpanReceived(event, state), {
    ...analyticsFold.init(),
    traceId: TRACE_ID,
  } as TraceAnalyticsData);
}

describe("trace folds past the processing cap", () => {
  describe("given a 753-span agent turn whose model calls continue past span 512", () => {
    const events = agentTurnEvents();
    const expected = expectedUsage(events);

    /** @scenario "The trace summary adds up tokens and cost from spans past the cap" */
    it(
      "sums the usage of every span into the trace summary",
      () => {
        const summary = foldSummary(events, createInitState());

        expect(summary.spanCount).toBe(753);
        expect(Number(summary.attributes[RESERVED_CACHE_READ_TOKENS])).toBe(22_119_470);
        expect(expected.cacheRead).toBe(22_119_470);
        expect(Number(summary.attributes[RESERVED_CACHE_CREATION_TOKENS])).toBe(
          expected.cacheCreation,
        );
        expect(summary.totalPromptTokenCount).toBe(expected.promptTokens);
        expect(summary.totalCompletionTokenCount).toBe(expected.completionTokens);
        expect(expected.cost).toBeGreaterThan(0);
        expect(summary.totalCost).toBeCloseTo(expected.cost, 5);
      },
      FOLD_TIMEOUT_MS,
    );

    /** @scenario "The trace analytics row adds up tokens and cost from spans past the cap" */
    it(
      "sums the usage of every span into the analytics row",
      () => {
        const analytics = foldAnalytics(events);
        const row = TraceAnalyticsFoldProjection.projectAnalyticsStateToRow({
          state: analytics,
          tenantId: "tenant-past-cap",
          version: "test",
        });

        expect(analytics.spanCount).toBe(753);
        expect(row.cacheReadTokens).toBe(22_119_470);
        expect(row.cacheWriteTokens).toBe(expected.cacheCreation);
        expect(row.promptTokens).toBe(expected.promptTokens);
        expect(row.completionTokens).toBe(expected.completionTokens);
        expect(row.totalCost).toBeCloseTo(expected.cost, 5);
      },
      FOLD_TIMEOUT_MS,
    );
  });

  describe("given a trace summary frozen at the cap", () => {
    const atCap: TraceSummaryData = {
      ...createInitState(),
      traceId: TRACE_ID,
      spanCount: MAX_PROCESSED_SPANS,
      traceName: "frozen name",
      computedInput: "frozen input",
      computedOutput: "frozen output",
      models: [MODEL],
      totalDurationMs: 2_000,
      tokensPerSecond: 5,
    };

    /** @scenario "The trace summary keeps its input, output and name frozen past the cap" */
    it("keeps IO and name but takes the new span's model", () => {
      const lateRoot = createSpanReceivedEvent({
        eventId: "evt-late-root",
        traceId: TRACE_ID,
        spanId: spanId(9_999),
        parentSpanId: null,
        name: "a different root",
        attributes: {
          "langwatch.span.type": "llm",
          "langwatch.input": "a different input",
          "langwatch.output": "a different output",
          "gen_ai.request.model": "gpt-5-mini",
          "gen_ai.usage.input_tokens": 10,
          "gen_ai.usage.output_tokens": 20,
        },
      });

      const next = summaryFold.handleTraceSpanReceived(lateRoot, atCap);

      expect(next.spanCount).toBe(MAX_PROCESSED_SPANS + 1);
      expect(next.traceName).toBe("frozen name");
      expect(next.computedInput).toBe("frozen input");
      expect(next.computedOutput).toBe("frozen output");
      expect(next.totalDurationMs).toBe(2_000);
      expect(next.models).toEqual(["gpt-5-mini", MODEL]);
      expect(next.totalPromptTokenCount).toBe(10);
      expect(next.totalCompletionTokenCount).toBe(20);
      expect(next.tokensPerSecond).toBe(5);
    });

    /** @scenario "The model list stops growing past the cap while usage keeps adding up" */
    it("keeps the model list at the cap and still adds the span's tokens", () => {
      const full = Array.from({ length: MAX_PROCESSED_SPANS }, (_, index) => `model-${index}`);
      const late = createSpanReceivedEvent({
        eventId: "evt-late-model",
        traceId: TRACE_ID,
        spanId: spanId(9_997),
        attributes: {
          "langwatch.span.type": "llm",
          "gen_ai.request.model": "gpt-5-mini",
          "gen_ai.usage.input_tokens": 10,
        },
      });

      const next = summaryFold.handleTraceSpanReceived(late, { ...atCap, models: full });

      expect(next.models).toHaveLength(MAX_PROCESSED_SPANS);
      expect(next.models[0]).toBe("gpt-5-mini");
      expect(next.totalPromptTokenCount).toBe(10);
    });

    /** @scenario "An unstorable span past the cap is only counted" */
    it("counts an unstorable span without touching usage", () => {
      const twiceScaled = String(1_700_000_000_500n * 1_000_000n * 1_000_000n);
      const unstorable = createSpanReceivedEvent({
        eventId: "evt-unstorable",
        traceId: TRACE_ID,
        spanId: spanId(9_998),
        startTimeUnixNano: twiceScaled,
        endTimeUnixNano: twiceScaled,
        attributes: { "gen_ai.usage.input_tokens": 10 },
      });

      const next = summaryFold.handleTraceSpanReceived(unstorable, atCap);

      expect(next).toEqual({ ...atCap, spanCount: MAX_PROCESSED_SPANS + 1 });
    });
  });
});
