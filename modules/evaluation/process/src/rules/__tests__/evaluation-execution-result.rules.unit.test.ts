import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";
import { instantEvalSkipped } from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it } from "vitest";

import { executionResultOf } from "../evaluation-execution-result.rules.ts";
import { instantEvalJudgeResult } from "../instant-eval-judge-result.rules.ts";

describe("executionResultOf", () => {
  describe("given a judge call billed before it skipped", () => {
    /** @scenario "A judge call billed before it skipped keeps that price as the evaluation's cost" */
    it.each([
      { reason: "classifier_failed", status: "error" },
      { reason: "classifier_input_too_large", status: "skipped" },
    ] as const)(
      "keeps the billed price on the $status result, so its cost row is written",
      ({ reason, status }) => {
        const result = instantEvalJudgeResult({
          judge: { evaluatorType: "langevals/llm_boolean", settings: { prompt: "is it polite?" } },
          judgement: instantEvalSkipped(reason),
          priceUsd: 0.0257725,
        });
        expect(
          executionResultOf({ result, evaluationThreadId: undefined, inputs: {} }),
        ).toMatchObject({ status, cost: { currency: "USD", amount: 0.0257725 } });
      },
    );
  });

  describe("given an error that names no cost", () => {
    it("carries no cost", () => {
      const result: SingleEvaluationResult = {
        status: "error",
        error_type: "EVALUATOR_ERROR",
        details: "boom",
        traceback: [],
      };
      expect(executionResultOf({ result, evaluationThreadId: undefined, inputs: {} }).cost).toBe(
        undefined,
      );
    });
  });
});
