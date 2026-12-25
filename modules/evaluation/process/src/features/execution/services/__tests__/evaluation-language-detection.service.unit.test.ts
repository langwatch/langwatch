/**
 * @vitest-environment node
 * @see modules/evaluation/specs/language-detection.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import {
  LANGUAGE_DETECTION,
  RIGHT_LANGUAGE_PROMPT,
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
import { guardrailPassesWhenUnrun } from "../../../../rules/evaluation-guardrail.rules.ts";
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

function setup({ judge, own = [] }: { judge: Judge; own?: string[] }) {
  const calls: InstantEvalJudgeCall[] = [];
  const service = EvaluationExecutionService.create({
    runs: { findTraceEvaluations: async () => [] },
    authz: createApiFixture(),
    traces: createApiFixture(),
    spanDigest: createApiFixture(),
    modelEnvResolver: createApiFixture(),
    langevalsClient: {
      evaluate: () => {
        throw new Error("language detection never reaches the evaluator service");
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
        model === undefined ? { kind: "langwatch" } : OWN_RESOLUTION,
      listDecisionModelsForProject: async () =>
        own.map((value): BuiltInModel => ({ value, label: value })),
    }),
    judgeRouting: {
      isRouted: async () => false,
      isInstantRouted: async () => false,
      isHostedOff: async () => false,
    },
    monitorJudgments: notKeptMonitorJudgments(),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
    privacy: createApiFixture<DataPrivacyApi>(),
  });
  const run = ({
    settings = {},
    data = TEXTS,
  }: { settings?: Record<string, unknown>; data?: Record<string, unknown> } = {}) =>
    service.executeForData({
      projectId: "project-1",
      evaluatorType: LANGUAGE_DETECTION,
      data: { type: "default", data },
      settings,
    });
  const instructions = () => calls.map((call) => call.questions[0]?.instructions);
  return { run, calls, instructions };
}

describe("Language detection", () => {
  describe("given settings that name no expected language", () => {
    /** @scenario "Language detection asks the question of the right language template" */
    it.each([
      { probability: 0.97, passed: false, score: 0, says: "not in the right language" },
      { probability: 0.02, passed: true, score: 1, says: "is in the right language" },
    ])("answers passed $passed at $probability", async ({ probability, says, ...verdict }) => {
      const { run, calls, instructions } = setup({ judge: answering(probability) });

      const result = await run({ settings: { check_for: "input_matches_output" } });

      expect(instructions()).toEqual([RIGHT_LANGUAGE_PROMPT]);
      expect(calls[0]?.text).toContain(TEXTS.input);
      expect(calls[0]?.text).toContain(TEXTS.output);
      expect(result).toMatchObject({
        status: "processed",
        ...verdict,
        details: expect.stringContaining(says),
        cost: { currency: "USD", amount: PRICE_USD },
      });
      expect(result).not.toHaveProperty("label");
    });

    /** @scenario "The settings no question reads are accepted" */
    it("asks the same question with a word count and a threshold", async () => {
      const { run, instructions } = setup({ judge: answering(0.1) });

      await run({ settings: { min_words: 40, threshold: 0.9 }, data: { ...TEXTS, output: "Ja" } });

      expect(instructions()).toEqual([RIGHT_LANGUAGE_PROMPT]);
    });
  });

  describe("given settings that name Dutch", () => {
    /** @scenario "A named language is what the question asks for" */
    it("reads the output alone when only the output must match", async () => {
      const { run, calls, instructions } = setup({ judge: answering(0.9) });

      await run({
        settings: { check_for: "output_matches_language", expected_language: "NL" },
      });

      expect(instructions()[0]).toContain("The right language is Dutch.");
      expect(calls[0]?.text).not.toContain(TEXTS.input);
    });

    /** @scenario "A named language is what the question asks for" */
    it("reads both when the input must match too", async () => {
      const { run, calls, instructions } = setup({ judge: answering(0.9) });

      await run({ settings: { check_for: "input_matches_output", expected_language: "NL" } });

      expect(instructions()[0]).toContain("The right language is Dutch, for both.");
      expect(calls[0]?.text).toContain(TEXTS.input);
    });
  });

  describe("given LangWatch Instant does not answer the project", () => {
    /** @scenario "Where LangWatch Instant is not available the project's own decision model answers" */
    it.each([
      { why: "it is not set up", judge: notSetUp },
      { why: "its allowance is used", judge: allowanceUsed },
    ])("asks the project's first own decision model when $why", async ({ judge }) => {
      const { run, calls, instructions } = setup({
        judge,
        own: ["langwatch/instant-evals", OWN_MODEL, "fireworks/decisions:rune"],
      });

      const result = await run();

      expect(result).toMatchObject({ status: "processed", passed: false, score: 0 });
      expect(calls.at(-1)?.decisionModel).toMatchObject({ model: OWN_MODEL });
      expect(instructions()).toEqual([RIGHT_LANGUAGE_PROMPT, RIGHT_LANGUAGE_PROMPT]);
    });

    /** @scenario "With no decision model at all the result says what to set up" */
    it("answers an error that says what to set up when there is no other model", async () => {
      const { run } = setup({ judge: notSetUp });

      const result = await run();

      expect(result).toMatchObject({
        status: "error",
        error_type: "classifier_not_configured",
        details: expect.stringContaining("Settings > Model Providers"),
      });
      expect(result).not.toHaveProperty("passed");
    });

    /** @scenario "A language guardrail that was not judged does not pass" */
    it("does not pass a guardrail that was not judged", () => {
      expect(guardrailPassesWhenUnrun({ evaluatorType: LANGUAGE_DETECTION })).toBe(false);
    });
  });

  describe("given a blank text", () => {
    /** @scenario "A text with nothing in it is skipped" */
    it("is skipped without asking a model", async () => {
      const { run, calls } = setup({ judge: answering(0.9) });

      const result = await run({ data: { input: "Bonjour", output: "  " } });

      expect(result).toMatchObject({
        status: "skipped",
        details: expect.stringContaining("output"),
      });
      expect(calls).toEqual([]);
    });
  });
});
