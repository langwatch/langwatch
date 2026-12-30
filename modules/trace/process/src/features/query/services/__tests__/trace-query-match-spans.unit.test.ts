/**
 * @vitest-environment node
 * The filters an online evaluation's match plan writes, matched in memory on one settled trace
 * with its span names and its evaluation results. ADR-239.
 */
import type {
  InMemoryTrace,
  TraceQueryEvaluationRun,
  TraceQuerySpanRow,
  TraceSummaryData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { traceQueryEvaluation } from "../../../../services/__tests__/fixtures/trace-query-services.fixtures.ts";

const summary: TraceSummaryData = {
  traceId: "trace-1",
  traceName: "checkout",
  spanCount: 1,
  totalDurationMs: 1500,
  computedIOSchemaVersion: "2025-12-18",
  computedInput: "where is my refund",
  computedOutput: "on its way",
  timeToFirstTokenMs: null,
  timeToLastTokenMs: null,
  tokensPerSecond: null,
  containsErrorStatus: false,
  containsOKStatus: true,
  errorMessage: null,
  models: ["gpt-6-luna"],
  totalCost: 0.8,
  nonBilledCost: null,
  totalPromptTokenCount: null,
  totalCompletionTokenCount: null,
  rootSpanType: null,
  topicId: null,
  subTopicId: null,
  selectedPromptId: null,
  selectedPromptSpanId: null,
  selectedPromptStartTimeMs: null,
  lastUsedPromptId: null,
  lastUsedPromptVersionNumber: null,
  lastUsedPromptVersionId: null,
  lastUsedPromptSpanId: null,
  lastUsedPromptStartTimeMs: null,
  annotationIds: [],
  outputFromRootSpan: false,
  outputSpanEndTimeMs: 0,
  blockedByGuardrail: false,
  containsAi: false,
  containsPrompt: false,
  tokensEstimated: false,
  LastEventOccurredAt: 0,
  occurredAt: 0,
  createdAt: 0,
  updatedAt: 0,
  attributes: { "metadata.channel": "web", "metadata.code": '007 "x"', "metadata.note": "a  b" },
};

const span = (name: string): TraceQuerySpanRow => ({ name, statusCode: 1, attributes: {} });

function trace(input: {
  spans?: TraceQuerySpanRow[] | null;
  evaluations?: TraceQueryEvaluationRun[] | null;
}): InMemoryTrace {
  return { summary, spans: input.spans ?? null, evaluations: input.evaluations ?? null };
}

const run = (evaluatorId: string, label: string): TraceQueryEvaluationRun => ({
  evaluatorId,
  evaluatorName: null,
  status: "processed",
  passed: false,
  score: 0.2,
  label,
});

describe("a match plan's filters on one settled trace", () => {
  it.each([
    'trace.attribute.metadata.channel:"web" AND model:"gpt-6-luna"',
    'traceName:"checkout" AND cost:>0.5 AND duration:<=2000',
    '(traceName:"other" OR traceName:"checkout")',
    'NOT (trace.attribute.metadata.channel:"api")',
    'trace.attribute.metadata.code:"007 \\"x\\""',
  ])("matches %s from the summary alone", (query) => {
    expect(traceQueryEvaluation.traceMatchesQuery(query, trace({}))).toBe(true);
  });

  /** @scenario "A trace that misses a condition of the plan is not judged" */
  it("refuses a trace whose model differs", () => {
    const query = 'trace.attribute.metadata.channel:"web" AND model:"gpt-6-sol"';

    expect(traceQueryEvaluation.traceMatchesQuery(query, trace({}))).toBe(false);
  });

  /** @scenario "A quoted value keeps its spaces when it is matched" */
  it("matches a quoted value with its runs of spaces as written", () => {
    const matches = (query: string) => traceQueryEvaluation.traceMatchesQuery(query, trace({}));

    expect(matches('trace.attribute.metadata.note:"a  b"')).toBe(true);
    expect(matches('trace.attribute.metadata.note:"a b"')).toBe(false);
  });

  /** @scenario "A filter past the node cap fails closed" */
  it("matches a ten-name list at the node cap and fails closed one node past it", () => {
    const names = ["checkout", ...Array.from({ length: 9 }, (_, index) => `other-${index}`)];
    const list = `(${names.map((name) => `traceName:"${name}"`).join(" OR ")})`;

    expect(traceQueryEvaluation.traceMatchesQuery(list, trace({}))).toBe(true);
    expect(traceQueryEvaluation.traceMatchesQuery(`(${list})`, trace({}))).toBe(false);
  });

  /** @scenario "A span-name filter matches a trace that has a span of that name" */
  it("matches a span name the trace has", () => {
    const spans = [span("plan"), span("issue_refund")];

    expect(
      traceQueryEvaluation.traceMatchesQuery('spanName:"issue_refund"', trace({ spans })),
    ).toBe(true);
  });

  /** @scenario "A negated span-name filter matches a trace with no span of that name" */
  it("matches a negated span name the trace does not have", () => {
    const spans = [span("plan")];

    expect(
      traceQueryEvaluation.traceMatchesQuery('NOT (spanName:"issue_refund")', trace({ spans })),
    ).toBe(true);
    expect(
      traceQueryEvaluation.traceMatchesQuery('spanName:"issue_refund"', trace({ spans })),
    ).toBe(false);
  });

  /** @scenario "A span-name filter fails closed when no spans were read" */
  it("fails closed on a span name when no spans were read", () => {
    expect(traceQueryEvaluation.traceMatchesQuery('spanName:"plan"', trace({}))).toBe(false);
    expect(traceQueryEvaluation.traceMatchesQuery('NOT (spanName:"plan")', trace({}))).toBe(false);
  });

  it("binds a label to the evaluator that gave it, each group on its own", () => {
    const query =
      '(trace.attribute.metadata.channel:"web") AND ((evaluator:"monitor-a" AND evaluatorLabel:"refund")) AND ((evaluator:"monitor-b" AND evaluatorLabel:"angry"))';
    const both = [run("monitor-a", "refund"), run("monitor-b", "angry")];
    const swapped = [run("monitor-a", "angry"), run("monitor-b", "refund")];

    expect(traceQueryEvaluation.traceMatchesQuery(query, trace({ evaluations: both }))).toBe(true);
    expect(traceQueryEvaluation.traceMatchesQuery(query, trace({ evaluations: swapped }))).toBe(
      false,
    );
  });
});
