/**
 * @vitest-environment node
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import {
  LANGUAGE_DETECTION,
  RIGHT_LANGUAGE_PROMPT,
  SAME_MEANING_PROMPT,
  type EvaluatorApi,
} from "@langwatch/evaluator-contract";
import {
  instantEvalSkipped,
  type InstantEvalJudgeApi,
  type InstantEvalJudgeCall,
} from "@langwatch/instant-eval-judge-contract";
import type { BuiltInModel, ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "../../../../__tests__/support/judge-files.fixtures.ts";
import { EvaluationExecutionService } from "../evaluation-execution.service.ts";

type Judge = InstantEvalJudgeApi["judge"];

const PRICE_USD = 0.0002;
const OWN_MODEL = "openai/decisions:gpt-6-luna";
const OWN_RESOLUTION = {
  kind: "own",
  model: OWN_MODEL,
  wire: "openai_decisions",
  providerModel: "gpt-6-luna",
  endpoint: "https://api.openai.com/v1/decisions",
  authHeader: "bearer",
  apiKey: "sk-test",
} as const;
const TEXTS = { input: "Waar is mijn bestelling?", output: "Your order ships tomorrow." };

/** The probability that the reply is in the wrong language. */
const answering =
  (probability: number): Judge =>
  async () => ({
    outcome: "judged",
    judgement: {
      verdicts: [{ questionId: "judge", probability }],
      inputTokens: 80,
      isTextTruncated: false,
    },
    priceUsd: PRICE_USD,
  });

const notSetUp: Judge = async () => ({
  outcome: "judged",
  judgement: instantEvalSkipped("classifier_not_configured"),
  priceUsd: 0,
});

const allowanceUsed: Judge = async () => ({
  outcome: "refused",
  code: "instant_eval_free_budget_exhausted",
  message: "The free Instant Evals allowance is used.",
});

function setup({
  judge,
  own = [],
  isSaas = true,
  ownColumn = false,
}: {
  /** The project's Instant Evals run on its own model. */
  ownColumn?: boolean;
  judge: Judge;
  own?: string[];
  isSaas?: boolean;
}) {
  const calls: InstantEvalJudgeCall[] = [];
  const service = EvaluationExecutionService.create({
    isSaas,
    runs: { findTraceEvaluations: async () => [] },
    authz: createApiFixture(),
    traces: createApiFixture(),
    spanDigest: createApiFixture(),
    modelEnvResolver: createApiFixture(),
    langevalsClient: {
      evaluate: () => {
        throw new Error("a retired evaluator never reaches the evaluator service");
      },
    },
    evaluators: createApiFixture<EvaluatorApi>({ augmentResult: ({ result }) => result }),
    workflowExecutor: createApiFixture(),
    judges: {
      judge: async (call) => {
        calls.push(call);
        // Only LangWatch's own model is unavailable in these cases.
        return call.decisionModel ? answering(0.9)(call) : judge(call);
      },
      routedSearchCall: async () => ({ outcome: "unrouted" }),
    },
    decisionModels: createApiFixture<ModelProviderApi>({
      resolveDecisionModel: async ({ model }) =>
        model === undefined && !ownColumn ? { kind: "langwatch" } : OWN_RESOLUTION,
      listDecisionModelsForProject: async () =>
        own.map((value): BuiltInModel => ({ value, label: value })),
    }),
    judgeRouting: {
      isRouted: async () => false,
      isInstantRouted: async () => false,
      isHostedOff: async () => false,
    },
    media: judgeFiles(),
    monitorJudgments: notKeptMonitorJudgments(),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
    privacy: createApiFixture<DataPrivacyApi>(),
  });
  const run = ({
    settings = {},
    data = TEXTS,
    evaluatorType = LANGUAGE_DETECTION,
  }: {
    settings?: Record<string, unknown>;
    data?: Record<string, unknown>;
    evaluatorType?: string;
  } = {}) =>
    service.executeForData({
      projectId: "project-1",
      evaluatorType,
      data: { type: "default", data },
      settings,
    });
  const instructions = () => calls.map((call) => call.questions[0]?.instructions);
  return { run, calls, instructions };
}

describe("a run that names a retired evaluator", () => {
  describe("given language detection with no expected language", () => {
    /** @scenario "A call by the old id runs the judge the upgrade writes" */
    it.each([
      { probability: 0.97, passed: false, score: 0, label: "true" },
      { probability: 0.02, passed: true, score: 1, label: "false" },
    ])("answers passed $passed at $probability", async ({ probability, ...verdict }) => {
      const { run, calls, instructions } = setup({ judge: answering(probability) });

      const result = await run({ settings: { check_for: "input_matches_output" } });

      expect(instructions()).toEqual([RIGHT_LANGUAGE_PROMPT]);
      expect(calls[0]?.decisionModel).toBeUndefined();
      expect(calls[0]?.text).toContain(TEXTS.input);
      expect(calls[0]?.text).toContain(TEXTS.output);
      expect(result).toMatchObject({
        status: "processed",
        ...verdict,
        details: expect.stringMatching(
          /^Ran as langevals\/llm_boolean on langwatch\/instant-evals\./,
        ),
        cost: { currency: "USD", amount: PRICE_USD },
      });
    });
  });

  describe("given a self-hosted install", () => {
    /** @scenario "A self-hosted install asks its own decision model" */
    it("asks the project's first own decision model", async () => {
      const { run, calls, instructions } = setup({
        isSaas: false,
        judge: notSetUp,
        own: ["langwatch/instant-evals", OWN_MODEL, "fireworks/decisions:rune"],
      });

      const result = await run();

      expect(result).toMatchObject({
        status: "processed",
        passed: false,
        details: expect.stringContaining(`on ${OWN_MODEL}.`),
      });
      expect(calls.map((call) => call.decisionModel?.model)).toEqual([OWN_MODEL]);
      expect(instructions()).toEqual([RIGHT_LANGUAGE_PROMPT]);
    });

    /** @scenario "With no decision model the result says what to set up" */
    it("answers an error that says what to set up when there is no model", async () => {
      const { run } = setup({ isSaas: false, judge: notSetUp });

      const result = await run();

      expect(result).toMatchObject({
        status: "error",
        error_type: "classifier_not_configured",
        details: expect.stringContaining("Settings > Model Providers"),
      });
      expect(result).not.toHaveProperty("passed");
    });
  });

  describe("given the organization's allowance is used", () => {
    /** @scenario "A used-up allowance is an error, not a free answer" */
    it("answers an error and asks no other model", async () => {
      const { run, calls } = setup({ judge: allowanceUsed, own: [OWN_MODEL] });

      const result = await run();

      expect(result).toMatchObject({
        status: "error",
        details: expect.stringContaining("allowance is used"),
      });
      expect(calls).toHaveLength(1);
    });
  });

  describe("given Instant Evals that run on the project's own model", () => {
    /** @scenario "The details name the model that answered" */
    it("asks that model and names it", async () => {
      const { run, calls } = setup({ judge: notSetUp, ownColumn: true });

      const result = await run();

      expect(calls.map((call) => call.decisionModel?.model)).toEqual([OWN_MODEL]);
      expect(result).toMatchObject({ details: expect.stringContaining(`on ${OWN_MODEL}.`) });
    });
  });

  describe("given an expected language for the output", () => {
    /** @scenario "The judge gets only the fields its question names" */
    it("sends the output and not the input", async () => {
      const { run, calls } = setup({ judge: answering(0.02) });

      await run({
        settings: { check_for: "output_matches_language", expected_language: "NL" },
      });

      expect(calls[0]?.text).toContain(TEXTS.output);
      expect(calls[0]?.text).not.toContain(TEXTS.input);
    });

    it("asks about the output alone when there is no input", async () => {
      const { run, calls } = setup({ judge: answering(0.02) });

      const result = await run({
        settings: { check_for: "output_matches_language", expected_language: "NL" },
        data: { output: TEXTS.output },
      });

      expect(result).toMatchObject({ status: "processed", passed: true });
      expect(calls).toHaveLength(1);
    });
  });

  describe("given no expected language", () => {
    /** @scenario "With no input and no expected language the check is skipped" */
    it.each([{ output: TEXTS.output }, { ...TEXTS, input: "  " }, { ...TEXTS, input: null }])(
      "skips %j and asks no model",
      async (data) => {
        const { run, calls } = setup({ judge: answering(0.97) });

        const result = await run({ data });

        expect(result).toMatchObject({
          status: "skipped",
          details: expect.stringContaining("no input to compare the output with"),
        });
        expect(calls).toEqual([]);
      },
    );
  });

  describe("given a word-overlap score", () => {
    const data = { output: "It ships tomorrow.", expected_output: "It leaves in a day." };

    /** @scenario "The BLEU and ROUGE scores ask whether the two texts say the same" */
    it.each([
      { evaluatorType: "ragas/bleu_score", probability: 0.96, passed: true, score: 1 },
      { evaluatorType: "ragas/rouge_score", probability: 0.03, passed: false, score: 0 },
    ])("answers $evaluatorType with $score", async ({ evaluatorType, probability, ...verdict }) => {
      const { run, calls, instructions } = setup({ judge: answering(probability) });

      const result = await run({ evaluatorType, data, settings: { rouge_type: "rougeL" } });

      expect(instructions()).toEqual([
        SAME_MEANING_PROMPT.replace("{{expected_output}}", "the expected output below"),
      ]);
      expect(calls[0]?.text).toContain(data.expected_output);
      expect(result).toMatchObject({ status: "processed", ...verdict });
    });

    /** @scenario "With no expected output there is nothing to compare" */
    it("skips a call with no expected output and asks no model", async () => {
      const { run, calls } = setup({ judge: answering(0.9) });

      const result = await run({
        evaluatorType: "ragas/bleu_score",
        data: { output: data.output },
      });

      expect(result).toMatchObject({
        status: "skipped",
        details: expect.stringContaining("no expected output"),
      });
      expect(calls).toEqual([]);
    });
  });
});
