/**
 * The evaluation's real guardrail check and execution over a given judge, for a peer's suite
 * that checks a guardrail through them (ADR-174 decision 16). Every other dependency throws:
 * a judge on Instant Evals reaches none of them.
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { EvaluationApi, EvaluationCostRecord } from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import { MemoryEvaluationInstantEvalResultsChannel } from "../../channels/memory/memory.evaluation-instant-eval-results.channel.ts";
import { EvaluationExecutionService } from "../../features/execution/services/evaluation-execution.service.ts";
import { EvaluationGuardrailCheckService } from "../../features/execution/services/evaluation-guardrail-check.service.ts";
import { EvaluationMonitorJudgmentsService } from "../../features/execution/services/evaluation-monitor-judgments.service.ts";
import { judgeFiles } from "./judge-files.fixtures.ts";

function unreachable(what: string): () => never {
  return () => {
    throw new Error(`a judge on Instant Evals never reaches ${what}`);
  };
}

/** `checkGuardrail` as the evaluation answers it, with each cost row it records kept. */
export function instantEvalGuardrailCheckOver({
  judges,
  costs = [],
  isHostedOff = false,
}: {
  judges: Pick<InstantEvalJudgeApi, "judge">;
  costs?: EvaluationCostRecord[];
  /** LangWatch's hosted models are switched off for the organization. */
  isHostedOff?: boolean;
}): Pick<EvaluationApi, "checkGuardrail"> {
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
      readTracesWithSpans: unreachable("a trace read"),
      readThreadsTraces: unreachable("a thread read"),
    },
    spanDigest: { format: unreachable("a span digest"), formatThread: unreachable("a thread") },
    modelEnvResolver: { resolveForEvaluator: unreachable("a model provider") },
    langevalsClient: { evaluate: unreachable("the evaluator service") },
    evaluators: createApiFixture<EvaluatorApi>({ augmentResult: ({ result }) => result }),
    workflowExecutor: { run: unreachable("a workflow") },
    judges: { ...judges, routedSearchCall: async () => ({ outcome: "unrouted" }) },
    projectModels: { findModelToCall: async () => null },
    decisionModels: {
      resolveDecisionModel: async () => ({ kind: "langwatch" }),
      listDecisionModelsForProject: async () => [],
    },
    judgeRouting: {
      isRouted: async () => false,
      isInstantRouted: async () => false,
      isHostedOff: async () => isHostedOff,
      isLangWatchJudgeOn: async () => false,
    },
    monitorJudgments: EvaluationMonitorJudgmentsService.create({
      results: MemoryEvaluationInstantEvalResultsChannel.create(),
      flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
    }),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
    privacy: createApiFixture<DataPrivacyApi>(),
  });
  const check = EvaluationGuardrailCheckService.create({
    runner: { runEvaluation: (input) => execution.executeForData(input) },
    ledger: {
      recordCost: async (input) => {
        costs.push(input);
        return { id: input.id };
      },
    },
  });

  return { checkGuardrail: (input) => check.check(input) };
}
