/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluator-error-taxonomy.feature
 */
import { EvaluatorExecutionError, evaluatorResultCauseOf } from "@langwatch/evaluation-contract";
import {
  INSTANT_EVAL_JUDGE_REFUSAL_CODES,
  INSTANT_EVAL_SKIP_REASONS,
} from "@langwatch/instant-eval-judge-contract";
import { EvaluatorConfigError } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { resultReasonFieldOf, thrownFailureCauseOf } from "../evaluation-failure-cause.rules.ts";
import {
  instantEvalRefusalResultOf,
  instantEvalSkipResultOf,
} from "../instant-eval-judge-result.rules.ts";

const LANGEVALS = { engine: null, evaluatorType: "langevals/llm_boolean" };
const CODE = { engine: { kind: "code" }, evaluatorType: "code/evaluator-1" };

describe("resultReasonFieldOf()", () => {
  describe("given each code Instant Evals skips or refuses with", () => {
    /** @scenario "Every code Instant Evals refuses with is filed under a cause without reading its text" */
    it.each([
      ...INSTANT_EVAL_SKIP_REASONS.map((code) => [code, instantEvalSkipResultOf(code)] as const),
      ...INSTANT_EVAL_JUDGE_REFUSAL_CODES.map(
        (code) => [code, instantEvalRefusalResultOf({ code, message: "Error code: 429" })] as const,
      ),
    ])("reads %s from the code", (code, result) => {
      if (result.status === "skipped") {
        expect(resultReasonFieldOf(result)).toEqual({ reason: code });
        return;
      }
      if (result.status !== "error") throw new Error("expected no verdict");
      const cause = evaluatorResultCauseOf({ error_type: result.error_type });
      expect(cause).toBeDefined();
      expect(resultReasonFieldOf(result)).toEqual({ reason: cause });
    });

    /** @scenario "Every code Instant Evals refuses with is filed under a cause without reading its text" */
    it("files a decision model that is not configured under disabled, not retired", () => {
      expect(resultReasonFieldOf(instantEvalSkipResultOf("classifier_not_configured"))).toEqual({
        reason: "evaluator_model_disabled",
      });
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

describe("thrownFailureCauseOf()", () => {
  it.each([
    [{ reason: "model_not_enabled" }, "evaluator_model_disabled"],
    [{ field: "contexts" }, "evaluator_missing_field"],
    [{}, undefined],
  ])("reads a config error's meta %j as %s", (meta, cause) => {
    const error = new EvaluatorConfigError("Refused", { meta });

    expect(thrownFailureCauseOf({ error, ...LANGEVALS })).toBe(cause);
  });

  it("leaves our own refusal to its text, from a customer's engine too", () => {
    const error = new EvaluatorExecutionError("Evaluator cannot be reached");

    expect(thrownFailureCauseOf({ error, ...LANGEVALS })).toBeUndefined();
    expect(thrownFailureCauseOf({ error, ...CODE })).toBeUndefined();
  });

  it("files anything else a customer's engine throws under evaluator_error", () => {
    const error = new Error("order 401 has no items");

    expect(thrownFailureCauseOf({ error, ...LANGEVALS })).toBeUndefined();
    expect(thrownFailureCauseOf({ error, ...CODE })).toBe("evaluator_error");
  });
});
