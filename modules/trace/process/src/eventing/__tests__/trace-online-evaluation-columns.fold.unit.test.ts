/**
 * Both trace folds carry the online evaluation columns: tool names and the conversation end from
 * spans, each online evaluation's latest judged result from its recorded outcome.
 */
import { createTenantId } from "@langwatch/eventing";
import {
  EVALUATION_OUTCOME_RECORDED_EVENT_TYPE,
  EVALUATION_OUTCOME_RECORDED_EVENT_VERSION_LATEST,
  type EvaluationOutcomeRecordedEvent,
  type EvaluationOutcomeRecordedEventData,
  MAX_PROCESSED_SPANS,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { TraceCanonicalisationService } from "../../features/derivation/services/trace-canonicalisation.service.ts";
import {
  TRACE_ANALYTICS_PROJECTION_VERSION_LATEST,
  TraceAnalyticsFoldProjection,
} from "../trace-derived.projection.ts";
import { TraceSummaryFoldProjection } from "../trace-summary.projection.ts";
import { createSpanReceivedEvent, createTestRuntime } from "./trace-summary-test.fixtures.ts";

const TRACE_ID = "aaaa0000000000000000000000000001";
const runtime = createTestRuntime();
const noStore = { store: async () => {}, get: async () => ({ kind: "empty" as const }) };
const summary = TraceSummaryFoldProjection.create({
  store: noStore,
  traceCanonicalisation: TraceCanonicalisationService.create(),
  runtime,
});
const analytics = TraceAnalyticsFoldProjection.create({
  store: noStore,
  traceCanonicalisation: TraceCanonicalisationService.create(),
  runtime,
});

function outcomeEvent(
  data: Partial<EvaluationOutcomeRecordedEventData> & { sourceEventId: string },
): EvaluationOutcomeRecordedEvent {
  return {
    id: `trace-event-${data.sourceEventId}`,
    type: EVALUATION_OUTCOME_RECORDED_EVENT_TYPE,
    version: EVALUATION_OUTCOME_RECORDED_EVENT_VERSION_LATEST,
    tenantId: createTenantId("tenant-1"),
    aggregateId: TRACE_ID,
    aggregateType: "trace",
    createdAt: 1_700_000_100_000,
    occurredAt: 1_700_000_000_500,
    data: {
      evaluationId: `evaluation-${data.sourceEventId}`,
      evaluatorName: "Task resolved",
      isGuardrail: false,
      status: "processed",
      passed: null,
      label: null,
      evaluationOccurredAt: 1_700_000_100_000,
      onlineEvaluationSlug: "task-resolved",
      ...data,
    },
  };
}

const spans = [
  createSpanReceivedEvent({
    spanId: "bbbb000000000001",
    name: "issue_refund",
    attributes: { "langwatch.span.type": "tool" },
  }),
  createSpanReceivedEvent({
    eventId: "evt-2",
    spanId: "bbbb000000000002",
    name: "reply",
    attributes: { "langwatch.conversation.ended": true },
  }),
];

describe("the trace summary fold", () => {
  describe("when a trace calls a tool, ends its conversation and is judged", () => {
    /** @scenario "A tool span adds its tool name to the trace" */
    /** @scenario "A span setting the reserved field ends the conversation" */
    /** @scenario "A judged online evaluation puts its label under its slug" */
    it("holds the tool, the end and the label under the slug", () => {
      const state = [
        ...spans,
        outcomeEvent({ sourceEventId: "e1", label: "unresolved", passed: false }),
      ].reduce((folded, event) => summary.apply(folded, event), summary.init());

      expect(state.toolNames).toEqual(["issue_refund"]);
      expect(state.conversationEnded).toBe(true);
      expect(state.evaluations).toEqual({
        "task-resolved": { value: "unresolved", occurredAt: 1_700_000_100_000 },
      });
    });
  });

  describe("when an outcome judged nothing", () => {
    /** @scenario "A run that judged nothing leaves the map as it was" */
    it("leaves the state as it was and mints no job for it", () => {
      const judged = summary.apply(
        summary.init(),
        outcomeEvent({ sourceEventId: "e1", label: "resolved" }),
      );
      const errored = outcomeEvent({ sourceEventId: "e2", status: "error" });
      const after = summary.apply(judged, errored);

      expect(after.evaluations).toEqual(judged.evaluations);
      const filter = summary.options.enqueue.filter;
      expect(filter(errored)).toBe(false);
      expect(filter(outcomeEvent({ sourceEventId: "e3", onlineEvaluationSlug: null }))).toBe(false);
      expect(filter(outcomeEvent({ sourceEventId: "e4", passed: true }))).toBe(true);
      expect(filter(spans[0]!)).toBe(true);
    });
  });
});

describe("the trace analytics fold", () => {
  describe("when a trace calls a tool and ends its conversation", () => {
    /** @scenario "A span setting the reserved field ends the conversation" */
    it("writes and reads back the tool names and the end", () => {
      const state = spans.reduce((folded, event) => analytics.apply(folded, event), {
        ...analytics.init(),
        traceId: TRACE_ID,
      });
      const row = TraceAnalyticsFoldProjection.projectAnalyticsStateToRow({
        state,
        tenantId: "tenant-1",
        version: TRACE_ANALYTICS_PROJECTION_VERSION_LATEST,
      });

      expect(row.toolNames).toEqual(["issue_refund"]);
      expect(row.conversationEnded).toBe(true);
      const decoded = TraceAnalyticsFoldProjection.traceAnalyticsStateFromRow(row);
      expect(decoded.toolNames).toEqual(["issue_refund"]);
      expect(decoded.conversationEnded).toBe(true);
    });
  });
});

describe("both trace folds past the processing cap", () => {
  /** @scenario "A span past the processing cap still adds its tool and can end the conversation" */
  it("adds a later tool and the conversation end", () => {
    const filler = Array.from({ length: MAX_PROCESSED_SPANS }, (_, index) =>
      createSpanReceivedEvent({
        eventId: `filler-${index}`,
        spanId: `cccc${String(index).padStart(12, "0")}`,
        name: "step",
      }),
    );
    const late = createSpanReceivedEvent({
      eventId: "late",
      spanId: "dddd000000000001",
      name: "tool-call",
      attributes: {
        "langwatch.span.type": "tool",
        "gen_ai.tool.name": "issue_refund",
        "langwatch.conversation.ended": true,
      },
    });
    const events = [...filler, late];
    const folded = events.reduce((state, event) => summary.apply(state, event), summary.init());
    const metrics = events.reduce((state, event) => analytics.apply(state, event), {
      ...analytics.init(),
      traceId: TRACE_ID,
    });

    expect(folded.spanCount).toBeGreaterThan(MAX_PROCESSED_SPANS);
    expect(folded.toolNames).toEqual(["issue_refund"]);
    expect(folded.conversationEnded).toBe(true);
    expect(metrics.toolNames).toEqual(["issue_refund"]);
    expect(metrics.conversationEnded).toBe(true);
  });
});
