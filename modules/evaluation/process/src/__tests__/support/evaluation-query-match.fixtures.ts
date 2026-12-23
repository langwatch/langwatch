/** Plans, monitors and a trace-read harness for the online evaluation match plan tests. */
import type { LangWatchQLExpression, LangWatchQLSelection } from "@langwatch/analytics-contract";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import { deriveMonitorMatchPlan, type MonitorMatchPlan } from "@langwatch/monitor-contract";
import type { TraceApi, TraceQuerySpanRow, TraceSummaryData } from "@langwatch/trace-contract";
import { expect, vi } from "vitest";

import type { EvaluationConversationMarkService } from "../../features/execution/services/evaluation-conversation-mark.service.ts";
import {
  EvaluationExecutionIntentService,
  type ExecuteEvaluationCommandDeps,
} from "../../features/execution/services/evaluation-execution-intent.service.ts";
import { EvaluationQueryMatchService } from "../../features/execution/services/evaluation-query-match.service.ts";
import { EvaluationMicrobatchFlagService } from "../../features/microbatch/services/evaluation-microbatch-flag.service.ts";
import { EvaluationMicrobatchQueueService } from "../../features/microbatch/services/evaluation-microbatch-queue.service.ts";
import { MemoryEvaluationMicrobatchQueueRepository } from "../../repositories/memory/memory.evaluation-microbatch-queue.repository.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
  type EvaluationExecutionFixtureOptions,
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
  endRule?: Record<string, unknown> | null;
  sample?: number;
  query?: string | null;
  dailyCapUsd?: number;
  /** The evaluator version the monitor runs; absent, none. */
  evaluator?: Record<string, unknown>;
  /** Absent, the empty list every editor save writes. */
  preconditions?: unknown;
  /** Whether a match answers to the preconditions; absent, as the move and the editor write. */
  preconditionsAfterQuery?: boolean;
}) {
  return buildMonitor({
    ...(input.evaluator === undefined ? {} : { evaluator: input.evaluator }),
    query: input.query === undefined ? "FROM traces WHERE ..." : input.query,
    matchPlan: input.plan,
    level: input.level ?? "trace",
    ...(input.endRule === undefined ? {} : { endRule: input.endRule }),
    sample: input.sample ?? 1,
    preconditions: input.preconditions ?? [],
    preconditionsAfterQuery: input.preconditionsAfterQuery ?? true,
    ...(input.dailyCapUsd === undefined ? {} : { dailyCapUsd: input.dailyCapUsd }),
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
    matches?: (input: { query: string; spans: TraceQuerySpanRow[] | null }) => boolean;
    /** Composes the micro-batch, which follows the editor flag; absent, there is none (ADR-239). */
    withMicrobatch?: boolean;
    /** The judged mark of conversation ends (ADR-260); absent, ends are judged without one. */
    conversationMarks?: Pick<EvaluationConversationMarkService, "claim">;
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
      (input.matches ?? (() => true))({ query: call.query, spans: call.spans ?? null }),
    ),
  };
  const flag = input.flag ?? true;
  const flags = {
    isEnabled: vi.fn(async () => {
      if (flag instanceof Error) throw flag;
      return flag;
    }),
  };
  const projects = { findOrganizationId: async () => "organization-test" };
  const queue = MemoryEvaluationMicrobatchQueueRepository.create();
  const queryMatch = EvaluationQueryMatchService.create({
    flags,
    projects,
    traces,
    ...(!input.withMicrobatch
      ? {}
      : {
          microbatch: {
            flag: EvaluationMicrobatchFlagService.create({ flags, projects }),
            queue: EvaluationMicrobatchQueueService.create({ queue }),
          },
        }),
    ...(input.conversationMarks ? { conversationMarks: input.conversationMarks } : {}),
  });
  return { traces, queryMatch, queue, flags };
}

export async function prepare(input: {
  monitor: ReturnType<typeof buildMonitor>;
  harness: ReturnType<typeof matchHarness>;
  attempt?: number;
  traceId?: string;
  overrides?: Partial<ExecuteEvaluationCommandData>;
  dailyCap?: ExecuteEvaluationCommandDeps["dailyCap"];
  resultColumns?: ExecuteEvaluationCommandDeps["resultColumns"];
  evaluatorVersions?: EvaluationExecutionFixtureOptions["evaluatorVersions"];
  monitorErrorRates?: ExecuteEvaluationCommandDeps["monitorErrorRates"];
  evaluators?: ExecuteEvaluationCommandDeps["evaluators"];
}) {
  const deps = {
    ...buildExecutionDeps({
      monitor: input.monitor,
      ...(input.evaluatorVersions ? { evaluatorVersions: input.evaluatorVersions } : {}),
    }),
    queryMatch: input.harness.queryMatch,
    ...(input.dailyCap ? { dailyCap: input.dailyCap } : {}),
    ...(input.resultColumns ? { resultColumns: input.resultColumns } : {}),
    ...(input.monitorErrorRates ? { monitorErrorRates: input.monitorErrorRates } : {}),
    ...(input.evaluators ? { evaluators: input.evaluators } : {}),
  };
  const events = await EvaluationExecutionIntentService.create(deps).handle(
    buildExecuteCommand({
      attempt: input.attempt ?? 2,
      ...(input.traceId ? { traceId: input.traceId } : {}),
      ...input.overrides,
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
