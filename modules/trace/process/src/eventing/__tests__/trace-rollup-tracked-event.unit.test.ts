/**
 * What a feedback event adds to the per-minute rollup, through the real normalisation.
 * @see modules/trace/specs/trace-projections.feature
 */
import { describe, expect, it } from "vitest";

import { buildTrackedEventSpan } from "../../rules/tracked-event-span.rules.ts";
import {
  type TraceAnalyticsRollupRow,
  TraceAnalyticsRollupMapProjection,
} from "../trace-rollup.projection.ts";
import { createSpanReceivedEvent, createTestRuntime } from "./trace-summary-test.fixtures.ts";

const traceId = "aaaa0000000000000000000000000001";
const runtime = createTestRuntime();
const rollup = TraceAnalyticsRollupMapProjection.create({
  store: { append: async () => {}, bulkAppend: async () => {} },
  spanCostService: runtime.spanCost,
  spanNormalization: runtime.spanNormalization,
});

const sumOf = (rows: (TraceAnalyticsRollupRow | null)[], measure: "traceCount" | "spanCount") =>
  rows.reduce((sum, row) => sum + (row?.[measure] ?? 0), 0);

describe("given a trace of two spans that got a thumbs up", () => {
  /** @scenario "A feedback event is not counted as a trace of its own" */
  it("counts one trace, with the feedback still among its spans", () => {
    const root = createSpanReceivedEvent({ traceId });
    const child = createSpanReceivedEvent({
      traceId,
      spanId: "bbbb000000000002",
      parentSpanId: root.data.span.spanId,
    });
    const feedback = createSpanReceivedEvent({ traceId });
    feedback.data.span = buildTrackedEventSpan({
      body: { trace_id: traceId, event_type: "thumbs_up_down", metrics: { vote: 1 } },
      eventId: "event-1",
      occurredAtMs: 1_700_000_060_000,
    });

    const rows = [root, child, feedback].map((event) => rollup.mapTraceSpanReceived(event));

    expect(feedback.data.span.parentSpanId).toBeNull();
    expect(sumOf(rows, "traceCount")).toBe(1);
    expect(sumOf(rows, "spanCount")).toBe(3);
  });
});
