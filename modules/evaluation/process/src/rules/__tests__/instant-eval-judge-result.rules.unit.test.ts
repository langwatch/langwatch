import { deriveEvaluatorResultCause } from "@langwatch/evaluation-contract";
import {
  instantEvalSkipped,
  type InstantEvalJudgement,
  type InstantEvalVerdict,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it } from "vitest";

import type { InstantEvalJudge } from "../instant-eval-judge-question.rules.ts";
import {
  instantEvalJudgeResult,
  instantEvalRecalledResultOf,
  instantEvalSkipResultOf,
  withStoppedJudgeNamed,
} from "../instant-eval-judge-result.rules.ts";

const booleanJudge: InstantEvalJudge = {
  evaluatorType: "langevals/llm_boolean",
  settings: { prompt: "return false if it mentions a competitor" },
};

type Verdict = Omit<InstantEvalVerdict, "questionId">;

function answered(verdict: Verdict): InstantEvalJudgement {
  return {
    verdicts: [{ questionId: "judge", ...verdict }],
    inputTokens: 500,
    isTextTruncated: false,
  };
}

describe("instantEvalJudgeResult", () => {
  describe("given a judgement read from a shortened input", () => {
    /** @scenario "A judgement read from a shortened input says so, and its verdict is unchanged" */
    it("keeps the verdict, says the input was shortened and carries the sizes", () => {
      const whole = instantEvalJudgeResult({
        judge: booleanJudge,
        judgement: answered({ probability: 0.82 }),
        priceUsd: 0.0001,
      });
      const cut = instantEvalJudgeResult({
        judge: booleanJudge,
        judgement: {
          ...answered({ probability: 0.82 }),
          isTextTruncated: true,
          textFitting: { originalTokens: 100_000, fittedTokens: 13_500 },
        },
        priceUsd: 0.0001,
      });

      expect(cut).toMatchObject({
        status: "processed",
        passed: true,
        score: 1,
        cost: { currency: "USD", amount: 0.0001 },
        raw_response: { input_fitted: { original_tokens: 100_000, fitted_tokens: 13_500 } },
      });
      expect(cut.details).toContain("Instant Evals: true, 82% confident");
      expect(cut.details).toContain("shortened from about 100000 to about 13500 tokens");
      expect(whole).not.toHaveProperty("raw_response");
    });

    /** @scenario "An evaluator call whose mapped text is cut before it reaches the judge says so" */
    it("reports the request's own cut, and both cuts as one when the judge cut again", () => {
      const inputFitting = { originalTokens: 170_000, fittedTokens: 23_000 };
      const builderOnly = instantEvalJudgeResult({
        judge: booleanJudge,
        judgement: answered({ probability: 0.82 }),
        priceUsd: 0.0001,
        fitting: inputFitting,
      });
      const both = instantEvalJudgeResult({
        judge: booleanJudge,
        judgement: {
          ...answered({ probability: 0.82 }),
          isTextTruncated: true,
          textFitting: { originalTokens: 23_000, fittedTokens: 13_500 },
        },
        priceUsd: 0.0001,
        fitting: inputFitting,
      });

      expect(builderOnly).toMatchObject({
        passed: true,
        raw_response: { input_fitted: { original_tokens: 170_000, fitted_tokens: 23_000 } },
      });
      expect(builderOnly.details).toContain("shortened from about 170000 to about 23000 tokens");
      expect(both).toMatchObject({
        raw_response: { input_fitted: { original_tokens: 170_000, fitted_tokens: 13_500 } },
      });
    });
  });

  describe("given a kept verdict for a text the request cut", () => {
    /** @scenario "A monitor's kept verdict for a text it shortened says so, as the first result did" */
    it("carries the same sentence and sizes as the first result, and no cost", () => {
      const fitting = { originalTokens: 74_097, fittedTokens: 23_079 };
      const judged = instantEvalJudgeResult({
        judge: booleanJudge,
        judgement: answered({ probability: 0.82 }),
        priceUsd: 0.0001,
        fitting,
      });
      const kept = instantEvalRecalledResultOf({
        judge: booleanJudge,
        verdict: { questionId: "judge", probability: 0.82 },
        fitting,
      });

      expect(kept).toEqual({
        status: "processed",
        passed: true,
        score: 1,
        details: judged.details,
        raw_response: { input_fitted: { original_tokens: 74_097, fitted_tokens: 23_079 } },
      });
      expect(
        instantEvalRecalledResultOf({
          judge: booleanJudge,
          verdict: { questionId: "judge", probability: 0.82 },
        }),
      ).not.toHaveProperty("raw_response");
    });
  });

  describe("given a boolean judge", () => {
    /** @scenario "A boolean judge passes when true is the likely answer" */
    it("passes with score 1 and a confidence line when true is likely", () => {
      expect(
        instantEvalJudgeResult({
          judge: booleanJudge,
          judgement: answered({ probability: 0.82 }),
          priceUsd: 0.0001,
        }),
      ).toEqual({
        status: "processed",
        passed: true,
        score: 1,
        details: "Instant Evals: true, 82% confident",
        cost: { currency: "USD", amount: 0.0001 },
      });
    });

    /** @scenario "A fail-condition prompt keeps its polarity" */
    it("does not pass with score 0 when false is likely", () => {
      expect(
        instantEvalJudgeResult({
          judge: booleanJudge,
          judgement: answered({ probability: 0.2 }),
          priceUsd: 0.0001,
        }),
      ).toMatchObject({
        status: "processed",
        passed: false,
        score: 0,
        details: "Instant Evals: false, 80% confident",
      });
    });
  });

  describe("given a score judge", () => {
    it("returns the answer on the judge's own range", () => {
      expect(
        instantEvalJudgeResult({
          judge: {
            evaluatorType: "langevals/llm_score",
            settings: { prompt: "rate", min: 0, max: 10 },
          },
          judgement: answered({ score: 8 }),
          priceUsd: 0,
        }),
      ).toMatchObject({ status: "processed", score: 8, details: "Instant Evals: 8" });
    });
  });

  describe("given a category judge", () => {
    /** @scenario "A category judge returns the most likely category" */
    it("labels the most likely category and leaves passed unset", () => {
      const result = instantEvalJudgeResult({
        judge: {
          evaluatorType: "langevals/llm_category",
          settings: {
            prompt: "sort",
            categories: [
              { name: "refund", description: "money back" },
              { name: "complaint", description: "unhappy" },
            ],
          },
        },
        judgement: answered({ label: "refund", probabilities: { refund: 0.64, complaint: 0.36 } }),
        priceUsd: 0,
      });
      expect(result).toMatchObject({
        status: "processed",
        label: "refund",
        details: "Instant Evals: refund, 64% confident",
      });
      expect(result).not.toHaveProperty("passed");
    });
  });

  describe("given a judge call answered with a price", () => {
    /** @scenario "The result's cost is the customer price" */
    it("carries that price in USD", () => {
      expect(
        instantEvalJudgeResult({
          judge: booleanJudge,
          judgement: answered({ probability: 0.9 }),
          priceUsd: 0.0042,
        }),
      ).toMatchObject({ cost: { currency: "USD", amount: 0.0042 } });
    });
  });

  describe("given a routed judge call billed before it skipped", () => {
    /** @scenario "A judge call billed before it skipped keeps that price as the evaluation's cost" */
    it.each([
      { reason: "classifier_failed", status: "error" },
      { reason: "classifier_input_too_large", status: "skipped" },
    ] as const)("keeps the billed price on the $status result", ({ reason, status }) => {
      expect(
        instantEvalJudgeResult({
          judge: booleanJudge,
          judgement: instantEvalSkipped(reason),
          priceUsd: 0.0257725,
        }),
      ).toMatchObject({ status, cost: { currency: "USD", amount: 0.0257725 } });
    });

    it("carries no cost when nothing was billed", () => {
      expect(
        instantEvalJudgeResult({
          judge: booleanJudge,
          judgement: instantEvalSkipped("classifier_failed"),
          priceUsd: 0,
        }),
      ).not.toHaveProperty("cost");
    });
  });

  describe("given the classifier skipped", () => {
    /** @scenario "A classifier skip maps to a result status" */
    it.each([
      { reason: "classifier_input_too_large", status: "skipped" },
      { reason: "classifier_not_configured", status: "error" },
      { reason: "classifier_rate_limited", status: "error" },
      { reason: "classifier_failed", status: "error" },
    ] as const)("maps $reason to $status", ({ reason, status }) => {
      const result = instantEvalJudgeResult({
        judge: booleanJudge,
        judgement: instantEvalSkipped(reason),
        priceUsd: 0,
      });
      expect(result.status).toBe(status);
      expect(result.details).toContain(reason);
    });

    /** @scenario "LangWatch's own spent gateway budget is told apart from a busy model" */
    it("says a spent LangWatch limit is LangWatch's fault, never a rate limit", () => {
      const result = instantEvalJudgeResult({
        judge: booleanJudge,
        judgement: instantEvalSkipped("classifier_hosted_limit_reached"),
        priceUsd: 0,
      });
      expect(result).toMatchObject({
        status: "error",
        error_type: "classifier_hosted_limit_reached",
        details: expect.stringContaining("This is on LangWatch's side"),
      });
      expect(result.details).not.toContain("rate limited");
      expect(deriveEvaluatorResultCause(result)).toBe("evaluator_internal_error");
    });

    it.each(["classifier_not_configured", "classifier_rate_limited", "classifier_failed"] as const)(
      "carries %s as the error type, so alerts can tell outages apart",
      (reason) => {
        expect(
          instantEvalJudgeResult({
            judge: booleanJudge,
            judgement: instantEvalSkipped(reason),
            priceUsd: 0,
          }),
        ).toMatchObject({ status: "error", error_type: reason, traceback: [] });
      },
    );
  });

  describe("given a boolean verdict with no probability", () => {
    it("is an error, never a confident false", () => {
      expect(
        instantEvalJudgeResult({
          judge: booleanJudge,
          judgement: answered({}),
          priceUsd: 0,
        }),
      ).toMatchObject({ status: "error", error_type: "classifier_failed" });
    });
  });

  describe("given an answer that holds no verdict for the question", () => {
    it("is an error, never a pass", () => {
      expect(
        instantEvalJudgeResult({
          judge: booleanJudge,
          judgement: { verdicts: [], inputTokens: 10, isTextTruncated: false },
          priceUsd: 0,
        }),
      ).toMatchObject({ status: "error", error_type: "classifier_failed" });
    });
  });
});

describe("instantEvalJudgeResult on a routed judgement", () => {
  /** @scenario "A routed result names the LangWatch Judge, never a backend" */
  it("names the LangWatch Judge and how many escalated", () => {
    const result = instantEvalJudgeResult({
      judge: booleanJudge,
      judgement: {
        ...answered({ probability: 0.92 }),
        costNanoUsd: 1_200,
        routing: {
          answeredBy: { anthropic: 1 },
          escalated: 1,
          mode: "instant",
          slot: "short",
          inputView: "full",
          flags: [],
          isLlmAnswered: true,
        },
      },
      priceUsd: 0.0001,
    });

    expect(result).toMatchObject({
      status: "processed",
      details: "True, 92% confident. LangWatch Judge, 1 escalated",
    });
  });

  /** @scenario "A routed result names the LangWatch Judge, never a backend" */
  it("names no backend that answered", () => {
    const result = instantEvalJudgeResult({
      judge: booleanJudge,
      judgement: {
        ...answered({ probability: 0.92 }),
        costNanoUsd: 1_200,
        routing: {
          answeredBy: { jev: 1, dm: 2 },
          escalated: 0,
          mode: "instant",
          slot: "short",
          inputView: "full",
          flags: [],
          isLlmAnswered: false,
        },
      },
      priceUsd: 0.0001,
    });

    expect(result.details).toBe("True, 92% confident. LangWatch Judge");
    expect(result.details).not.toMatch(/\b(jev|dm)\b/);
  });

  /** @scenario "A routed result names the LangWatch Judge, never a backend" */
  it("reads exactly as before when the judgement was not routed", () => {
    const result = instantEvalJudgeResult({
      judge: booleanJudge,
      judgement: answered({ probability: 0.92 }),
      priceUsd: 0.0001,
    });

    expect(result).toMatchObject({ details: "Instant Evals: true, 92% confident" });
  });

  const NAMED: {
    kind: string;
    judge: InstantEvalJudge;
    verdict: Verdict;
    escalated: number;
    details: string;
  }[] = [
    {
      kind: "true or false",
      judge: booleanJudge,
      verdict: { probability: 0.08 },
      escalated: 0,
      details: "False, 92% confident. LangWatch Judge",
    },
    {
      kind: "true or false with one answer escalated",
      judge: booleanJudge,
      verdict: { probability: 0.92 },
      escalated: 1,
      details: "True, 92% confident. LangWatch Judge, 1 escalated",
    },
    {
      kind: "score",
      judge: {
        evaluatorType: "langevals/llm_score",
        settings: { prompt: "rate", min: 0, max: 10 },
      },
      verdict: { score: 8 },
      escalated: 0,
      details: "8. LangWatch Judge",
    },
    {
      kind: "category, as the member wrote it",
      judge: {
        evaluatorType: "langevals/llm_category",
        settings: {
          prompt: "sort",
          categories: [
            { name: "refund", description: "money back" },
            { name: "true", description: "a category named like an answer" },
          ],
        },
      },
      verdict: { label: "true", probabilities: { refund: 0.36, true: 0.64 } },
      escalated: 0,
      details: "true, 64% confident. LangWatch Judge",
    },
  ];

  /** @scenario "A result that names its model does not also say Instant Evals" */
  it.each(NAMED)(
    "reads the answer, then the model: $kind",
    ({ judge, verdict, escalated, details }) => {
      const result = instantEvalJudgeResult({
        judge,
        judgement: {
          ...answered(verdict),
          costNanoUsd: 1_200,
          routing: {
            answeredBy: { anthropic: 1 },
            escalated,
            mode: "instant",
            slot: "short",
            inputView: "full",
            flags: [],
            isLlmAnswered: true,
          },
        },
        priceUsd: 0.0001,
      });

      expect(result.details).toBe(details);
    },
  );
});

describe("withStoppedJudgeNamed", () => {
  const JUDGE_PICK = { isRoutable: false, isLangWatchJudge: true };
  const EVALS_PICK = { isRoutable: true, isLangWatchJudge: false };
  const INSTANT_PICK = { isRoutable: false, isLangWatchJudge: false };

  /** @scenario "A judge that could not answer is named by its model" */
  it.each([
    ["LangWatch Judge", JUDGE_PICK, "LangWatch Judge"],
    ["LangWatch Evals", EVALS_PICK, "LangWatch Evals"],
    ["LangWatch Instant", INSTANT_PICK, "Instant Evals"],
  ])("names %s in an error and in a skip", (_model, pick, name) => {
    const error = instantEvalSkipResultOf("classifier_timed_out");
    const skip = instantEvalSkipResultOf("classifier_input_too_large");

    expect(withStoppedJudgeNamed({ result: error, ...pick })).toEqual({
      ...error,
      details: expect.stringMatching(
        new RegExp(`^${name} could not judge this trace: classifier_timed_out\\.`),
      ),
    });
    expect(withStoppedJudgeNamed({ result: skip, ...pick })).toEqual({
      ...skip,
      details: `${name} skipped this evaluation: classifier_input_too_large`,
    });
  });

  /** @scenario "A judge that could not answer is named by its model" */
  it("leaves a provider's own model and a verdict as they are", () => {
    const own = {
      ...instantEvalSkipResultOf("classifier_failed"),
      details: "OpenAI: Instant Evals could not judge this trace: classifier_failed",
    };
    const verdict = {
      status: "processed" as const,
      passed: true,
      details: "Instant Evals: true, 92% confident",
    };

    expect(withStoppedJudgeNamed({ result: own, ...EVALS_PICK })).toEqual(own);
    expect(withStoppedJudgeNamed({ result: verdict, ...EVALS_PICK })).toEqual(verdict);
  });
});
