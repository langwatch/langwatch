/**
 * The evaluation's real guardrail check and execution over a given judge, for a peer's suite
 * that checks a guardrail through them (ADR-174 decision 16). Every other dependency throws:
 * a judge on Instant Evals reaches none of them.
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { type EvaluationApi, type EvaluationCostRecord } from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import { EvaluatorConfigError, type ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import { MemoryEvaluationInstantEvalResultsChannel } from "../../channels/memory/memory.evaluation-instant-eval-results.channel.ts";
import { EvaluationExecutionService } from "../../features/execution/services/evaluation-execution.service.ts";
import { EvaluationGuardrailCheckService } from "../../features/execution/services/evaluation-guardrail-check.service.ts";
import { EvaluationLlmJudgeService } from "../../features/execution/services/evaluation-llm-judge.service.ts";
import { EvaluationMonitorJudgmentsService } from "../../features/execution/services/evaluation-monitor-judgments.service.ts";
import { judgeFiles } from "./judge-files.fixtures.ts";

function unreachable(what: string): () => never {
  return () => {
    throw new Error(`a judge on Instant Evals never reaches ${what}`);
  };
}

type ExecutionDeps = Parameters<typeof EvaluationExecutionService.create>[0];

/** The LLM judge of a project, on a server without the NLP service. */
function llmJudgeWith({
  isEditorOn,
  hasLangevals,
}: {
  /** release_online_evaluations_editor */
  isEditorOn: boolean;
  hasLangevals: boolean;
}): EvaluationLlmJudgeService {
  return EvaluationLlmJudgeService.create({
    models: createApiFixture<ModelProviderApi>({
      assertEvaluatorModelEnabled: async () => {},
      getExecutionProviders: async () => ({}),
      judgeStructured: async () => {
        throw new EvaluatorConfigError("The NLP service is needed for LLM judges.", {
          meta: { reason: "nlp_service_not_configured" },
        });
      },
    }),
    flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => isEditorOn }),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
    evaluators: createApiFixture<EvaluatorApi>({ augmentResult: ({ result }) => result }),
    media: judgeFiles(),
    hasLangevals,
  });
}

/** `checkGuardrail` as the evaluation answers it, with each cost row it records kept. */
export function instantEvalGuardrailCheckOver({
  judges,
  costs = [],
  isHostedOff = false,
  isEditorOn,
  overrides = {},
}: {
  judges: Pick<InstantEvalJudgeApi, "judge">;
  costs?: EvaluationCostRecord[];
  /** LangWatch's hosted models are switched off for the organization. */
  isHostedOff?: boolean;
  /** release_online_evaluations_editor; without it the case reaches no LLM judge. */
  isEditorOn?: boolean;
  /** What a judge on another model reaches, in place of what throws here. */
  overrides?: Partial<ExecutionDeps>;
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
    },
    monitorJudgments: EvaluationMonitorJudgmentsService.create({
      results: MemoryEvaluationInstantEvalResultsChannel.create(),
      flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
    }),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
    privacy: createApiFixture<DataPrivacyApi>(),
    ...(isEditorOn === undefined
      ? {}
      : { llmJudge: llmJudgeWith({ isEditorOn, hasLangevals: false }) }),
    ...overrides,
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

/** `checkGuardrail` on a server with langevals, which answers, and without the NLP service. */
export function azureGuardrailCheckOver({
  isEditorOn,
  isPassed,
}: {
  /** release_online_evaluations_editor */
  isEditorOn: boolean;
  /** What langevals says of each text. */
  isPassed: boolean;
}): Pick<EvaluationApi, "checkGuardrail"> {
  const overrides: Partial<ExecutionDeps> = {
    isSaas: false,
    modelEnvResolver: { resolveForEvaluator: async () => ({ env: {}, headers: {} }) },
    langevalsClient: { evaluate: async () => ({ status: "processed", passed: isPassed }) },
    llmJudge: llmJudgeWith({ isEditorOn, hasLangevals: true }),
  };
  return instantEvalGuardrailCheckOver({
    judges: { judge: unreachable("another model") },
    overrides,
  });
}
