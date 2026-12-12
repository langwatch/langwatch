/** Plans, monitors and a trace-read harness for the online evaluation match plan tests. */
import type { LangWatchQLExpression, LangWatchQLSelection } from "@langwatch/analytics-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { EvaluationRunData } from "@langwatch/evaluation-contract";
import { deriveMonitorMatchPlan, type MonitorMatchPlan } from "@langwatch/monitor-contract";
import type {
  TraceApi,
  TraceQueryEvaluationRun,
  TraceQuerySpanRow,
  TraceSummaryData,
} from "@langwatch/trace-contract";
import { expect, vi } from "vitest";

import { EvaluationExecutionIntentService } from "../../features/execution/services/evaluation-execution-intent.service.ts";
import { EvaluationQueryMatchService } from "../../features/execution/services/evaluation-query-match.service.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./evaluation-execution.fixtures.ts";

export const column = (name: string): LangWatchQLExpression => ({ kind: "column", name });
export const literal = (value: string): LangWatchQLExpression => ({ kind: "literal", value });
export const call = (name: string, ...args: LangWatchQLExpression[]): LangWatchQLExpression => ({
  kind: "call",
  name,
  arguments: args,
});
export const traceIdIn = (
  view: string,
  conditions: LangWatchQLExpression[],
): LangWatchQLExpression =>
  call("in", column("TraceId"), {
    kind: "subquery",
    view,
    columns: ["TraceId"],
    conditions: conditions.map((expression) => ({ text: "", expression })),
  });

export const CHANNEL_WEB = call(
  "equals",
  call("arrayElement", column("Attributes"), literal("metadata.channel")),
  literal("web"),
);
export const MODEL_LUNA = call("has", column("Models"), literal("gpt-6-luna"));
export const SPAN_REFUND = traceIdIn("spans", [
  call("equals", column("SpanName"), literal("issue_refund")),
]);
export const LABELLED_REFUND = traceIdIn("evaluations", [
  call("equals", column("EvaluatorId"), literal("monitor-a")),
  call("equals", column("Label"), literal("refund")),
]);

export function planOf(
  conditions: LangWatchQLExpression[],
  selections: LangWatchQLSelection[] = [],
): MonitorMatchPlan {
  return deriveMonitorMatchPlan({
    level: "trace",
    conditions: conditions.map((expression) => ({ text: "", expression })),
    selections,
    endRule: null,
    endConditions: [],
  });
}

/** Preconditions the arriving trace never meets: the fixture's trace has no input. */
export const REFUSING_PRECONDITIONS = [{ field: "input", rule: "contains", value: "hello" }];

export function queryMonitor(input: {
  plan: MonitorMatchPlan;
  level?: "trace" | "thread";
  sample?: number;
  query?: string | null;
}) {
  return buildMonitor({
    query: input.query === undefined ? "FROM traces WHERE ..." : input.query,
    matchPlan: input.plan,
    level: input.level ?? "trace",
    sample: input.sample ?? 1,
    preconditions: REFUSING_PRECONDITIONS,
  });
}

export const SUMMARY: TraceSummaryData = {
  traceId: "trace-evaluation-test",
  traceName: "checkout",
  spanCount: 1,
  totalDurationMs: 100,
  computedIOSchemaVersion: "2025-12-18",
  computedInput: null,
  computedOutput: null,
  timeToFirstTokenMs: null,
  timeToLastTokenMs: null,
  tokensPerSecond: null,
  containsErrorStatus: false,
  containsOKStatus: true,
  errorMessage: null,
  models: [],
  totalCost: null,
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
  attributes: {},
};

/** The trace reads the plan makes, with a matcher that answers the way the test says. */
export function matchHarness(
  input: {
    flag?: boolean | Error;
    summary?: TraceSummaryData | null;
    spans?: TraceQuerySpanRow[];
    /** False when the span read hit its row cap. */
    spansComplete?: boolean;
    runs?: Pick<EvaluationRunData, "evaluatorId" | "label">[];
    matches?: (input: {
      query: string;
      spans: TraceQuerySpanRow[] | null;
      evaluations: TraceQueryEvaluationRun[] | null;
    }) => boolean;
  } = {},
) {
  const traces = {
    findSummary: vi.fn<TraceApi["findSummary"]>(async () =>
      input.summary === undefined ? SUMMARY : input.summary,
    ),
    getEvaluationMatchSpans: vi.fn<TraceApi["getEvaluationMatchSpans"]>(async () => ({
      spans: input.spans ?? [],
      complete: input.spansComplete ?? true,
    })),
    matchesFilterQuery: vi.fn<TraceApi["matchesFilterQuery"]>((call) =>
      (input.matches ?? (() => true))({
        query: call.query,
        spans: call.spans ?? null,
        evaluations: call.evaluations,
      }),
    ),
  };
  const runs = {
    findByTraceId: vi.fn(async () => (input.runs ?? []) as EvaluationRunData[]),
  };
  const authz: Pick<AuthzApi, "authorizeInternal"> = {
    authorizeInternal: vi.fn(
      async () => ({}) as Awaited<ReturnType<AuthzApi["authorizeInternal"]>>,
    ),
  };
  const flag = input.flag ?? true;
  const queryMatch = EvaluationQueryMatchService.create({
    flags: {
      isEnabled: vi.fn(async () => {
        if (flag instanceof Error) throw flag;
        return flag;
      }),
    },
    projects: { findOrganizationId: async () => "organization-test" },
    traces,
    runs,
    authz,
  });
  return { traces, runs, queryMatch };
}

export async function prepare(input: {
  monitor: ReturnType<typeof buildMonitor>;
  harness: ReturnType<typeof matchHarness>;
  attempt?: number;
  traceId?: string;
}) {
  const deps = {
    ...buildExecutionDeps({ monitor: input.monitor }),
    queryMatch: input.harness.queryMatch,
  };
  const events = await EvaluationExecutionIntentService.create(deps).handle(
    buildExecuteCommand({
      attempt: input.attempt ?? 2,
      ...(input.traceId ? { traceId: input.traceId } : {}),
    }),
  );
  return { deps, events };
}

export const skippedBecause = (details: string) => [
  expect.objectContaining({
    type: "lw.evaluation.reported",
    data: expect.objectContaining({ status: "skipped", details }),
  }),
];
export const PRECONDITIONS_UNMET = expect.objectContaining({
  type: "lw.evaluation.reported",
  data: expect.objectContaining({ status: "skipped" }),
});
