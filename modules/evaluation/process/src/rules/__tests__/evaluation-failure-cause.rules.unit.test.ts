/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluator-error-taxonomy.feature
 */
import { EvaluatorExecutionError } from "@langwatch/evaluation-contract";
import {
  INSTANT_EVAL_JUDGE_REFUSAL_CODES,
  INSTANT_EVAL_SKIP_REASONS,
} from "@langwatch/instant-eval-judge-contract";
import { EvaluatorConfigError } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import {
  resultReasonFieldOf,
  deriveThrownFailureCause,
} from "../evaluation-failure-cause.rules.ts";
import {
  instantEvalRefusalResultOf,
  instantEvalSkipResultOf,
  langWatchJudgeOffResultOf,
} from "../instant-eval-judge-result.rules.ts";

const LANGEVALS = { engine: null, evaluatorType: "langevals/llm_boolean" };
const CODE = { engine: { kind: "code" }, evaluatorType: "code/evaluator-1" };

/** Only an input that is too large is the trace's own shape, so it skips and keeps its code. */
const REASON_OF_CODE = [
  ["classifier_not_configured", "evaluator_model_disabled"],
  ["classifier_key_invalid", "evaluator_credential_invalid"],
  ["classifier_hosted_limit_reached", "evaluator_internal_error"],
  ["classifier_rate_limited", "evaluator_rate_limited"],
  ["classifier_provider_unavailable", "evaluator_provider_unavailable"],
  ["classifier_timed_out", "evaluator_timeout"],
  ["classifier_input_too_large", "classifier_input_too_large"],
  ["classifier_failed", "evaluator_error"],
  ["query_cost_ceiling", "evaluator_error"],
  ["instant_eval_project_unknown", "evaluator_error"],
  ["instant_eval_hosted_disabled", "evaluator_hosted_models_off"],
  ["instant_eval_hosted_classifier_only", "evaluator_hosted_models_off"],
  ["instant_eval_hosted_unreadable", "evaluator_error"],
  ["instant_eval_free_budget_exhausted", "evaluator_free_evals_used_up"],
] as const;

describe("resultReasonFieldOf()", () => {
  describe("given each code Instant Evals skips or refuses with", () => {
    /** @scenario "Every code Instant Evals refuses with is filed under a cause without reading its text" */
    it.each(REASON_OF_CODE)("reads %s as %s", (code, reason) => {
      const skips = INSTANT_EVAL_SKIP_REASONS.filter((each) => each === code);
      const refusals = INSTANT_EVAL_JUDGE_REFUSAL_CODES.filter((each) => each === code);
      const results = [
        ...skips.map(instantEvalSkipResultOf),
        ...refusals.map((each) =>
          instantEvalRefusalResultOf({ code: each, message: "Error code: 429" }),
        ),
      ];
      expect(results.map(resultReasonFieldOf)).toEqual(results.map(() => ({ reason })));
    });

    it("lists every code", () => {
      expect(REASON_OF_CODE.map(([code]) => code).toSorted()).toEqual(
        [
          ...new Set([...INSTANT_EVAL_SKIP_REASONS, ...INSTANT_EVAL_JUDGE_REFUSAL_CODES]),
        ].toSorted(),
      );
    });

    /** @scenario "Every code Instant Evals refuses with is filed under a cause without reading its text" */
    it("files a decision model that is not configured under disabled, not retired", () => {
      expect(resultReasonFieldOf(instantEvalSkipResultOf("classifier_not_configured"))).toEqual({
        reason: "evaluator_model_disabled",
      });
    });
  });

  /** @scenario "An LLM judge on LangWatch Judge (preview) never runs on another model" */
  it("files a judge on LangWatch Judge that is off under its own cause", () => {
    expect(resultReasonFieldOf(langWatchJudgeOffResultOf())).toEqual({
      reason: "evaluator_langwatch_judge_off",
    });
  });

  it("reads a provider's error from its text, and stores nothing for one it cannot name", () => {
    const errored = (details: string) =>
      resultReasonFieldOf({ status: "error", error_type: "Error", details, traceback: [] });

    expect(errored("Error code: 401 - Incorrect API key provided")).toEqual({
      reason: "evaluator_credential_invalid",
    });
    expect(errored("division by zero")).toEqual({});
  });
});

describe("deriveThrownFailureCause()", () => {
  it.each([
    [{ reason: "model_not_enabled" }, "evaluator_model_disabled"],
    [{ field: "contexts" }, "evaluator_missing_field"],
    [{}, undefined],
  ])("reads a config error's meta %j as %s", (meta, cause) => {
    const error = new EvaluatorConfigError("Refused", { meta });

    expect(deriveThrownFailureCause({ error, ...LANGEVALS })).toBe(cause);
  });

  it("leaves our own refusal to its text, from a customer's engine too", () => {
    const error = new EvaluatorExecutionError("Evaluator cannot be reached");

    expect(deriveThrownFailureCause({ error, ...LANGEVALS })).toBeUndefined();
    expect(deriveThrownFailureCause({ error, ...CODE })).toBeUndefined();
  });

  /** @scenario "A run the engine never finished is not filed as the customer's own error" */
  it("files anything else a customer's engine throws as our own failure", () => {
    const error = new TypeError("fetch failed: 401");

    expect(deriveThrownFailureCause({ error, ...LANGEVALS })).toBeUndefined();
    expect(deriveThrownFailureCause({ error, ...CODE })).toBe("evaluator_internal_error");
  });
});
