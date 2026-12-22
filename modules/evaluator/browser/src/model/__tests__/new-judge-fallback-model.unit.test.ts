import { AVAILABLE_EVALUATORS, getEvaluatorDefaultSettings } from "@langwatch/evaluator-contract";
import { INSTANT_EVAL_JUDGE_MODEL_ID } from "@langwatch/instant-eval-judge-contract";
import { DEFAULT_MODEL } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { newJudgeFallbackModel } from "../new-judge-fallback-model.ts";

const released = { isHostedReleased: true, isJudgeRouted: true };
const newProject = { hasEnabledProvider: false };

function defaultModelOf({
  evaluatorType,
  fallbackModel,
  resolvedDefaultModel = null,
}: {
  evaluatorType: keyof typeof AVAILABLE_EVALUATORS;
  fallbackModel: string;
  resolvedDefaultModel?: string | null;
}) {
  const settings = getEvaluatorDefaultSettings(
    AVAILABLE_EVALUATORS[evaluatorType],
    { defaultModel: resolvedDefaultModel, embeddingsModel: null },
    { defaultModel: fallbackModel, embeddingsModel: "openai/text-embedding-3-small" },
  ) as { model?: string };
  return settings.model;
}

describe("newJudgeFallbackModel", () => {
  describe("given LangWatch Evals (preview) is released and the project has no default model and no enabled provider", () => {
    /** @scenario A new project's LLM judge defaults to LangWatch Evals (preview) where it is released */
    it("fills a new llm_boolean judge with LangWatch Evals (preview)", () => {
      const fallbackModel = newJudgeFallbackModel({
        evaluatorType: "langevals/llm_boolean",
        ...released,
        ...newProject,
      });

      expect(defaultModelOf({ evaluatorType: "langevals/llm_boolean", fallbackModel })).toBe(
        INSTANT_EVAL_JUDGE_MODEL_ID,
      );
    });

    /** @scenario An evaluator LangWatch Evals (preview) does not answer keeps today's default */
    it("keeps today's default for an evaluator the hosted judge does not answer", () => {
      const fallbackModel = newJudgeFallbackModel({
        evaluatorType: "ragas/faithfulness",
        ...released,
        ...newProject,
      });

      expect(defaultModelOf({ evaluatorType: "ragas/faithfulness", fallbackModel })).toBe(
        DEFAULT_MODEL,
      );
    });
  });

  /** @scenario A project with its own provider keeps today's default */
  it("keeps today's default when the project has an enabled provider", () => {
    const fallbackModel = newJudgeFallbackModel({
      evaluatorType: "langevals/llm_boolean",
      ...released,
      hasEnabledProvider: true,
    });

    expect(defaultModelOf({ evaluatorType: "langevals/llm_boolean", fallbackModel })).toBe(
      DEFAULT_MODEL,
    );
  });

  /** @scenario A project's own default model still wins */
  it("lets the project's own default model win", () => {
    const fallbackModel = newJudgeFallbackModel({
      evaluatorType: "langevals/llm_boolean",
      ...released,
      ...newProject,
    });

    expect(
      defaultModelOf({
        evaluatorType: "langevals/llm_boolean",
        fallbackModel,
        resolvedDefaultModel: "anthropic/claude-sonnet-4",
      }),
    ).toBe("anthropic/claude-sonnet-4");
  });

  /** @scenario Where LangWatch Evals (preview) is not released the default is unchanged */
  it.each([
    { isHostedReleased: false, isJudgeRouted: true },
    { isHostedReleased: true, isJudgeRouted: false },
  ])(
    "keeps today's default when released is $isHostedReleased and routed is $isJudgeRouted",
    (gate) => {
      const fallbackModel = newJudgeFallbackModel({
        evaluatorType: "langevals/llm_boolean",
        ...gate,
        ...newProject,
      });

      expect(defaultModelOf({ evaluatorType: "langevals/llm_boolean", fallbackModel })).toBe(
        DEFAULT_MODEL,
      );
    },
  );
});
