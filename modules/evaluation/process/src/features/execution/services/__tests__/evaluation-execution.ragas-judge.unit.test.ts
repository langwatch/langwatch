/**
 * @vitest-environment node
 * @see modules/evaluator/specs/ragas-judges.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import {
  type EvaluatorApi,
  type EvaluatorEngine,
  RAGAS_FACTUAL_CORRECTNESS,
  RAGAS_FAITHFULNESS,
  RAGAS_RESPONSE_CONTEXT_PRECISION,
  RAGAS_RESPONSE_CONTEXT_RECALL,
  RAGAS_RESPONSE_RELEVANCY,
  RAGAS_RUBRICS_BASED_SCORING,
  RAGAS_SQL_QUERY_EQUIVALENCE,
  RAGAS_SUMMARIZATION_SCORE,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "../../../../__tests__/support/judge-files.fixtures.ts";
import { evaluatorDataOfVariables } from "../../../../rules/evaluation-dispatch.rules.ts";
import { EvaluationExecutionService } from "../evaluation-execution.service.ts";
import { EvaluationLlmJudgeService } from "../evaluation-llm-judge.service.ts";

type JudgeStructuredInput = Parameters<ModelProviderApi["judgeStructured"]>[0];

const MODEL = "anthropic/claude-sonnet-5";
const FIELDS = {
  input: "When does the shop open?",
  output: "The shop opens at nine.",
  contexts: ["The shop opens at nine."],
  expected_output: "It opens at nine.",
  expected_contexts: ["CREATE TABLE shop (opens int)"],
};
const USAGE = {
  inputTokens: 1,
  cacheReadInputTokens: 0,
  cacheWriteInputTokens: 0,
  outputTokens: 1,
  reasoningTokens: 0,
};

const passing = { item: "The shop opens at nine.", reason: "It is said", passes: true };
/** An answer for each shape a judge may ask for; the first the schema accepts is given. */
const ANSWERS = [
  { result: true },
  { score: 1 },
  { items: [passing], expected_items: [passing], says_dont_know: false },
  { contexts: [{ context: 1, reason: "It says so", passes: true }] },
];

function unreachable(): never {
  throw new Error("a RAGAS check never reaches the evaluator service");
}

function setup({ enabled = true }: { enabled?: boolean } = {}) {
  const asked: JudgeStructuredInput[] = [];
  const projects = createApiFixture<ProjectApi>({ findOrganizationId: async () => "org-1" });
  const evaluators = createApiFixture<EvaluatorApi>({ augmentResult: ({ result }) => result });
  const judgeStructured = async (input: JudgeStructuredInput) => {
    asked.push(input);
    const [object] = ANSWERS.flatMap((answer) => {
      const read = input.schema.safeParse({ reasoning: "Fine", ...answer });
      return read.success ? [read.data] : [];
    });
    return { object, model: MODEL, usage: USAGE, costUsd: 0.001 };
  };
  const service = EvaluationExecutionService.create({
    comparisons: createApiFixture(),
    isSaas: true,
    traces: createApiFixture(),
    runs: { findTraceEvaluations: async () => [] },
    authz: createApiFixture(),
    spanDigest: createApiFixture(),
    modelEnvResolver: { resolveForEvaluator: unreachable },
    langevalsClient: { evaluate: unreachable },
    evaluators,
    workflowExecutor: createApiFixture(),
    judges: createApiFixture(),
    decisionModels: createApiFixture<ModelProviderApi>(),
    projectModels: { findModelToCall: async () => MODEL },
    judgeRouting: {
      isRouted: async () => false,
      isInstantRouted: async () => false,
      isHostedOff: async () => false,
      isLangWatchJudgeOn: async () => false,
    },
    monitorJudgments: notKeptMonitorJudgments(),
    projects,
    privacy: createApiFixture<DataPrivacyApi>(),
    media: judgeFiles(),
    llmJudge: EvaluationLlmJudgeService.create({
      models: createApiFixture<ModelProviderApi>({
        judgeStructured: judgeStructured as ModelProviderApi["judgeStructured"],
        assertEvaluatorModelEnabled: async ({ model }) => {
          if (!enabled) throw new Error(`${model} is not enabled`);
        },
      }),
      flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
      projects,
      evaluators,
      media: judgeFiles(),
    }),
  });
  const run = ({
    evaluatorType,
    settings = { model: MODEL },
    data = FIELDS,
    engine,
  }: {
    evaluatorType: string;
    settings?: Record<string, unknown>;
    data?: Record<string, unknown>;
    engine?: EvaluatorEngine;
  }) =>
    service.executeForData({
      projectId: "project-1",
      evaluatorType,
      data: { type: "default", data },
      settings,
      ...(engine
        ? { monitor: { id: "monitor-1", isGuardrail: false, engine, isThreadLevel: false } }
        : {}),
    });
  return { run, asked };
}

describe("a run that names a RAGAS check", () => {
  describe("given a project whose online evaluations editor is off", () => {
    /** @scenario "A RAGAS check is answered by its judge whatever the editor flag says" */
    it.each([
      { evaluatorType: RAGAS_FAITHFULNESS, score: 1 },
      { evaluatorType: RAGAS_FACTUAL_CORRECTNESS, score: 1 },
      { evaluatorType: RAGAS_RESPONSE_CONTEXT_RECALL, score: 1 },
      { evaluatorType: RAGAS_RESPONSE_CONTEXT_PRECISION, score: expect.closeTo(1) },
      // The one question passes, and the summary is as long as its source.
      { evaluatorType: RAGAS_SUMMARIZATION_SCORE, score: expect.closeTo(0.5) },
      { evaluatorType: RAGAS_RUBRICS_BASED_SCORING, score: 1 },
      { evaluatorType: RAGAS_RESPONSE_RELEVANCY, score: 1 },
      { evaluatorType: RAGAS_SQL_QUERY_EQUIVALENCE, passed: true },
    ])("asks the model picked for $evaluatorType", async ({ evaluatorType, ...verdict }) => {
      const { run, asked } = setup();

      const result = await run({ evaluatorType });

      expect(asked.map(({ model }) => model)).toEqual([MODEL]);
      expect(result).toMatchObject({
        status: "processed",
        ...verdict,
        cost: { currency: "USD", amount: 0.001 },
      });
    });

    /** @scenario "An online evaluation of a RAGAS check runs the same judge" */
    it("asks it for an online evaluation the upgrade has not touched", async () => {
      const { run, asked } = setup();
      const engine: EvaluatorEngine = { kind: "specialised", evaluatorType: RAGAS_FAITHFULNESS };

      const result = await run({ evaluatorType: RAGAS_FAITHFULNESS, engine });

      expect(result).toMatchObject({ status: "processed", score: 1 });
      expect(asked[0]?.promptCache?.key).toBe("project-1:monitor-1");
    });
  });

  describe("given a query that does not select a field the check requires", () => {
    const engineOf = (evaluatorType: string): EvaluatorEngine => ({
      kind: "specialised",
      evaluatorType,
    });

    /** @scenario "A run without a required field is an error that costs nothing" */
    it.each([
      { evaluatorType: RAGAS_FAITHFULNESS, field: "output" },
      { evaluatorType: RAGAS_FAITHFULNESS, field: "contexts" },
      { evaluatorType: RAGAS_FACTUAL_CORRECTNESS, field: "output" },
      { evaluatorType: RAGAS_FACTUAL_CORRECTNESS, field: "expected_output" },
      { evaluatorType: RAGAS_RESPONSE_CONTEXT_RECALL, field: "contexts" },
      { evaluatorType: RAGAS_RESPONSE_CONTEXT_RECALL, field: "expected_output" },
      { evaluatorType: RAGAS_RESPONSE_CONTEXT_PRECISION, field: "contexts" },
      { evaluatorType: RAGAS_SUMMARIZATION_SCORE, field: "output" },
      { evaluatorType: RAGAS_SUMMARIZATION_SCORE, field: "contexts" },
      { evaluatorType: RAGAS_RUBRICS_BASED_SCORING, field: "input" },
      { evaluatorType: RAGAS_RUBRICS_BASED_SCORING, field: "output" },
      { evaluatorType: RAGAS_RESPONSE_RELEVANCY, field: "output" },
      { evaluatorType: RAGAS_SQL_QUERY_EQUIVALENCE, field: "expected_contexts" },
    ])("refuses $evaluatorType without $field and asks no model", async (missing) => {
      const { evaluatorType, field } = missing;
      const { run, asked } = setup();
      const variables = Object.fromEntries(
        Object.entries(FIELDS).filter(([name]) => name !== field),
      );
      const { data } = evaluatorDataOfVariables({ evaluatorType, variables });

      await expect(
        run({ evaluatorType, data, engine: engineOf(evaluatorType) }),
      ).rejects.toMatchObject({ code: "evaluator_missing_field", meta: { field } });
      expect(asked).toEqual([]);
    });

    it("measures a summary that arrives as a list by its JSON", async () => {
      const { run } = setup();
      const data = { output: ["aa", "bb"], contexts: ["a".repeat(100)] };

      const result = await run({ evaluatorType: RAGAS_SUMMARIZATION_SCORE, data });

      expect(result).toMatchObject({ score: expect.closeTo(0.5 + 0.89 / 2, 5) });
    });
  });

  describe("given a check saved without a model", () => {
    /** @scenario "The model the customer picked stays" */
    it("names none, so the project's own default runs", async () => {
      const { run, asked } = setup();

      await run({ evaluatorType: RAGAS_FAITHFULNESS, settings: {} });

      expect(asked).toHaveLength(1);
      expect(asked[0]).not.toHaveProperty("model");
    });
  });

  describe("given a model the project did not enable", () => {
    /** @scenario "A RAGAS check on a model that is not enabled is refused before it is asked" */
    it("throws the refusal and asks no model", async () => {
      const { run, asked } = setup({ enabled: false });

      await expect(run({ evaluatorType: RAGAS_FAITHFULNESS })).rejects.toThrow("not enabled");
      expect(asked).toEqual([]);
    });
  });
});
