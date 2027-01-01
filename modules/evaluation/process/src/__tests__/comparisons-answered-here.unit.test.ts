/**
 * @vitest-environment node
 * Both comparison ids through the run itself and the evaluate route: the module's own comparison
 * judges them and langevals is never asked (ADR-291).
 * @see specs/experiments/comparison.feature
 */
import { bindMiddlewareContext, createRestRuntime } from "@langwatch/api/rest";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type {
  ModelProviderApi,
  ModelProviderJudgeStructuredInput,
} from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization, restTestProjectDoor } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it } from "vitest";
import type { z } from "zod";

import { EvaluationComparisonService } from "../features/execution/services/evaluation-comparison.service.ts";
import { EvaluationExecutionService } from "../features/execution/services/evaluation-execution.service.ts";
import { EvaluationVerdictRunService } from "../features/execution/services/evaluation-verdict-run.service.ts";
import {
  evaluationsLegacyRest,
  guardrailCallCredential,
} from "../transport/evaluations-legacy.rest.ts";
import { notKeptMonitorJudgments } from "./support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "./support/judge-files.fixtures.ts";
import { lateEvaluateCallsOverMemory } from "./support/late-evaluate-calls.fixtures.ts";

const PROJECT_ID = "project-1";
const MODEL = "openai/gpt-5-mini";
const PAIRWISE = "langevals/pairwise_compare";
const COMPARISONS = [
  {
    evaluatorType: "langevals/select_best_compare",
    data: {
      input: "Capital of France?",
      golden: "PARIS",
      candidates: [
        { id: "variant_1", output: "Lyon" },
        { id: "variant_2", output: "Paris" },
      ],
    },
  },
  {
    evaluatorType: PAIRWISE,
    data: {
      input: "Capital of France?",
      golden: "PARIS",
      candidate_a_id: "variant_1",
      candidate_a_output: "Lyon",
      candidate_b_id: "variant_2",
      candidate_b_output: "Paris",
    },
  },
] as const;

const unused = (): never => {
  throw new Error("a comparison never reaches this");
};

/** The run over the real comparison, whose judge always picks the reply "Paris". */
function composed() {
  const shown: string[] = [];
  const evaluators = createApiFixture<EvaluatorApi>({ augmentResult: ({ result }) => result });
  const judgeStructured = async (ask: ModelProviderJudgeStructuredInput<z.ZodType>) => {
    const text = JSON.stringify(ask.messages);
    shown.push(text);
    const winner = /(Candidate_\d): Paris/.exec(text)?.[1];
    const usage = {
      inputTokens: 1,
      cacheReadInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 1,
      reasoningTokens: 0,
    };
    const object = ask.schema.parse({ reasoning: "Right", winner }) as never;
    return { object, model: MODEL, usage, costUsd: 0 };
  };
  const execution = EvaluationExecutionService.create({
    comparisons: EvaluationComparisonService.create({
      models: createApiFixture<ModelProviderApi>({
        assertEvaluatorModelEnabled: async () => undefined,
        judgeStructured,
      }),
      evaluators,
    }),
    isSaas: true,
    evaluators,
    media: judgeFiles(),
    runs: { findTraceEvaluations: async () => [] },
    authz: { authorizeInternal: unused },
    traces: { readTracesWithSpans: unused, readThreadsTraces: unused },
    spanDigest: { format: unused, formatThread: unused },
    modelEnvResolver: { resolveForEvaluator: unused },
    langevalsClient: { evaluate: unused },
    workflowExecutor: { run: unused },
    judges: { judge: unused, routedSearchCall: async () => ({ outcome: "unrouted" }) },
    projectModels: { findModelToCall: async () => null },
    decisionModels: {
      resolveDecisionModel: async () => ({ kind: "langwatch" }),
      listDecisionModelsForProject: async () => [],
    },
    judgeRouting: {
      isRouted: async () => false,
      isInstantRouted: async () => false,
      isHostedOff: async () => false,
      isLangWatchJudgeOn: async () => false,
    },
    monitorJudgments: notKeptMonitorJudgments(),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
    privacy: createApiFixture<DataPrivacyApi>(),
  });
  const runner = EvaluationVerdictRunService.create({ execution });
  return { runner, shown, call: evaluateRouteOver(runner) };
}

/** The evaluate route over the same run. */
function evaluateRouteOver(runner: EvaluationVerdictRunService) {
  const app = createApiFixture<EvaluationApi>({
    ...lateEvaluateCallsOverMemory(),
    guardrailCallsFailClosed: async () => false,
    findModelForFeature: async () => null,
    findMonitorBySlug: async () => null,
    listCustomEvaluators: async () => [],
    reportEvaluation: async () => undefined,
    recordEvaluationCost: async () => ({ id: "cost-1" }),
    runEvaluator: (input) => runner.runEvaluation(input),
  } as Partial<EvaluationApi>);
  const rest = createRestRuntime({
    authorization: restTestAuthorization(),
    identity: {
      ...restTestProjectDoor({ actor: { type: "user", id: "user-1" }, projectId: PROJECT_ID }),
      authorize: () => ({ permitted: true }) as never,
    },
  });
  const mounted = rest.mount(evaluationsLegacyRest.router(), {
    app: () => app,
    middlewareContext: [
      bindMiddlewareContext(guardrailCallCredential, () => ({ principal: null })),
    ],
    onError: (error, context) => context.json({ error: String(error) }, 500),
  });
  return async ({ evaluatorType, ...body }: Record<string, unknown>) => {
    const response = await mounted.fetch(
      new Request(`http://api.test/api/evaluations/${String(evaluatorType)}/evaluate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    return { status: response.status, body: await response.json() };
  };
}

describe("given a comparison asked by either of its ids", () => {
  /** @scenario "A comparison is judged in the app under both of its ids" */
  it.each(COMPARISONS)("judges $evaluatorType here", async ({ evaluatorType, data }) => {
    const { runner, shown } = composed();

    const result = await runner.runEvaluation({
      projectId: PROJECT_ID,
      evaluatorType,
      settings: { model: MODEL },
      data: { type: "default", data },
    });

    expect(result).toMatchObject({ status: "processed", score: 1, label: "variant_2" });
    expect(shown).toHaveLength(2);
  });

  /** @scenario "A pairwise call to the evaluate API reads the pairwise defaults" */
  it.each([
    {
      settings: {},
      calls: 2,
      isGoldenShown: true,
      reads: /Candidate_1: Lyon[^]*Candidate_2: Paris/,
    },
    {
      settings: { swap_and_confirm: false, has_golden_answer: false },
      calls: 1,
      isGoldenShown: false,
      reads: /Candidate_1: Lyon[^]*Candidate_2: Paris/,
    },
    {
      settings: { prompt: "{golden}? {candidate_a_output} or {candidate_b_output}" },
      calls: 2,
      isGoldenShown: true,
      reads: /"PARIS\? Candidate_1: Lyon or Candidate_2: Paris/,
    },
  ])("answers a pairwise call with $settings", async (called) => {
    const { settings, calls, isGoldenShown, reads } = called;
    const { call, shown } = composed();
    const [, { evaluatorType, data }] = COMPARISONS;

    const answered = await call({ evaluatorType, data, settings: { model: MODEL, ...settings } });

    expect(answered).toMatchObject({ status: 200, body: { label: "variant_2" } });
    expect(shown).toHaveLength(calls);
    expect(shown[0]?.includes("PARIS")).toBe(isGoldenShown);
    expect(shown[0]).toMatch(reads);
  });
});
