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
import { agent, chat, fold, runtime, totals } from "./trace-summary-agent-report.fixtures.ts";
import { createInitState } from "./trace-summary-test.fixtures.ts";

const aiSdk7Agent = agent({ id: "agent", parent: null, input: 8, output: 35 });

describe("log usage folded into a trace with an agent report", () => {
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
});
