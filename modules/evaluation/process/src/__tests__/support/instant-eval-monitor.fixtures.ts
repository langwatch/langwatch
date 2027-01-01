/**
 * A monitor whose judge is on Instant Evals, run through the real command, receipt and
 * execution services. Only the judge leaf's Api and the trace read are doubles.
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { EvaluationProcessingEvent } from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  INSTANT_EVAL_JUDGE_MODEL_ID,
  type InstantEvalJudgeApi,
  type InstantEvalJudgeCall,
} from "@langwatch/instant-eval-judge-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace } from "@langwatch/trace-contract";
import { vi } from "vitest";

import { MemoryEvaluationInstantEvalResultsChannel } from "../../channels/memory/memory.evaluation-instant-eval-results.channel.ts";
import { EvaluationExecutionIntentService } from "../../features/execution/services/evaluation-execution-intent.service.ts";
import { EvaluationExecutionReceiptService } from "../../features/execution/services/evaluation-execution-receipt.service.ts";
import { EvaluationExecutionService } from "../../features/execution/services/evaluation-execution.service.ts";
import type { EvaluationPlanReader } from "../../features/execution/services/evaluation-judge-refusal.service.ts";
import { EvaluationMonitorJudgmentsService } from "../../features/execution/services/evaluation-monitor-judgments.service.ts";
import type { EvaluationJudgeRouting } from "../../services/evaluation-judge-route.service.ts";
import {
  buildExecutionDeps,
  buildMonitor,
  TestCostRecorder,
} from "./evaluation-execution.fixtures.ts";
import { judgeFiles } from "./judge-files.fixtures.ts";

export const INSTANT_EVAL_MONITOR_PROJECT_ID = "project-evaluation-test";

type Judge = InstantEvalJudgeApi["judge"];

/**
 * The real service over in-memory results with `release_instant_eval_results` off:
 * nothing is recalled or kept.
 */
export function notKeptMonitorJudgments(): EvaluationMonitorJudgmentsService {
  return EvaluationMonitorJudgmentsService.create({
    results: MemoryEvaluationInstantEvalResultsChannel.create(),
    flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
  });
}

function traceOf({
  projectId,
  traceId,
  threadId,
  output = "it ships tomorrow",
}: {
  projectId: string;
  traceId: string;
  threadId?: string;
  output?: string;
}): Trace {
  return {
    trace_id: traceId,
    project_id: projectId,
    metadata: threadId === undefined ? {} : { thread_id: threadId },
    input: { value: "where is my order?" },
    output: { value: output },
    timestamps: { started_at: 0, inserted_at: 0, updated_at: 0 },
    spans: [],
  };
}

/** The monitor's command handler, the judge calls it made, and the cost rows it wrote. */
export function buildInstantEvalMonitor({
  judge,
  monitorJudgments = notKeptMonitorJudgments(),
  judgeRouting = {
    isRouted: async () => false,
    isInstantRouted: async () => false,
    isHostedOff: async () => false,
    isLangWatchJudgeOn: async () => false,
  },
  projects = createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
  plans,
  traceId = "trace-evaluation-test",
  level = "trace",
  output,
}: {
  judge: Judge;
  monitorJudgments?: Pick<EvaluationMonitorJudgmentsService, "recall" | "keep">;
  judgeRouting?: EvaluationJudgeRouting;
  projects?: Pick<ProjectApi, "findOrganizationId">;
  /** The organization's plan, read when the judge refuses for the Instant Evals limit. */
  plans?: EvaluationPlanReader;
  traceId?: string;
  /** A thread-level monitor reads its trace's thread, rendered as one conversation. */
  level?: "trace" | "thread";
  /** The trace's output, the text its judge reads; a short reply by default. */
  output?: string;
}) {
  const calls: InstantEvalJudgeCall[] = [];
  const traceRead = () =>
    traceOf({
      projectId: INSTANT_EVAL_MONITOR_PROJECT_ID,
      traceId,
      ...(level === "thread" ? { threadId: "thread-evaluation-test" } : {}),
      ...(output === undefined ? {} : { output }),
    });
  const execution = EvaluationExecutionService.create({
    comparisons: createApiFixture(),
    isSaas: true,
    media: judgeFiles(),
    runs: { findTraceEvaluations: async () => [] },
    authz: {
      authorizeInternal: async () => {
        throw new Error("these cases read no earlier evaluations");
      },
    },
    traces: {
      readTracesWithSpans: vi.fn(async () => [traceRead()]),
      readThreadsTraces: vi.fn(async () => [traceRead()]),
    },
    spanDigest: {
      format: vi.fn(async () => ""),
      formatThread: vi.fn(async () => "user: where is my order?\nassistant: it ships tomorrow"),
    },
    modelEnvResolver: {
      resolveForEvaluator: () => {
        throw new Error("a judge on Instant Evals looks up no model provider");
      },
    },
    langevalsClient: {
      evaluate: () => {
        throw new Error("a judge on Instant Evals never reaches the evaluator service");
      },
    },
    evaluators: createApiFixture<EvaluatorApi>({ augmentResult: ({ result }) => result }),
    workflowExecutor: {
      run: () => {
        throw new Error("a judge never runs an evaluation workflow");
      },
    },
    judges: {
      judge: async (input) => {
        calls.push(input);
        return judge(input);
      },
      routedSearchCall: async () => ({ outcome: "unrouted" }),
    },
    projectModels: { findModelToCall: async () => null },
    decisionModels: {
      resolveDecisionModel: async () => ({ kind: "langwatch" }),
      listDecisionModelsForProject: async () => [],
    },
    judgeRouting,
    monitorJudgments,
    projects,
    ...(plans ? { plans } : {}),
    privacy: createApiFixture<DataPrivacyApi>(),
  });
  const costRecorder = new TestCostRecorder();
  const deps = buildExecutionDeps({
    monitor: buildMonitor({
      checkType: "langevals/llm_boolean",
      parameters: { model: INSTANT_EVAL_JUDGE_MODEL_ID, prompt: "is the reply polite?" },
      level,
    }),
  });
  const handler = EvaluationExecutionIntentService.create({
    ...deps,
    executionReceipt: EvaluationExecutionReceiptService.create({
      execution,
      costs: costRecorder,
    }),
  });

  return { handler, calls, costRecorder };
}

/** The one reported event a handled command appends. */
export function reportedOf(events: EvaluationProcessingEvent[]) {
  const event = events.find((candidate) => candidate.type === "lw.evaluation.reported");
  if (!event || event.type !== "lw.evaluation.reported") {
    throw new Error("expected a reported evaluation event");
  }
  return event.data;
}
