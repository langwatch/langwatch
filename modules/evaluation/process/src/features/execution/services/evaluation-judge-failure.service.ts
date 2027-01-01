/**
 * States a failed LLM judge call as the run's error, or hands a passing failure back to the queue
 * (ADR-238). A provider's text can echo a key or the judged content, so the run and the log keep
 * the cause, the model and a reference.
 * @see modules/evaluation/specs/evaluate-api-llm-judge.feature
 */
import {
  EvaluatorExecutionError,
  evaluatorFailureHintOf,
  evaluatorFailureOf,
  type EvaluatorFailure,
  type EvaluatorFailureCause,
  providerErrorTextOf,
} from "@langwatch/evaluation-contract";
import { generate } from "@langwatch/ksuid";
import { AiCallFailedError, AiContentFilteredError } from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";

import type { CausedEvaluationResult } from "../../../rules/evaluation-failure-cause.rules.ts";
import { judgeProviderNameOf } from "../../../rules/evaluation-judge-provider.rules.ts";

const logger = createLogger("langwatch:evaluation:llm-judge");

/** A failed call no cause names; the log names the judge's model under the run's reference. */
const UNNAMED_FAILURE = "The judge model call failed. Run it again, or pick another model.";

/** The causes a call that is tried again names; any other reads as a model out of reach. */
const SAYS_WHY: ReadonlySet<EvaluatorFailureCause> = new Set([
  "evaluator_rate_limited",
  "evaluator_cannot_run",
]);

/** Failures of LangWatch's own side, so the text names no provider. */
const NOT_THE_PROVIDERS: ReadonlySet<EvaluatorFailureCause> = new Set([
  "evaluator_cannot_run",
  "evaluator_credits_used_up",
  "evaluator_gateway_budget_reached",
]);

/** Spent accounts and budgets, which no retry refills even when they answer 429. */
const SPENT: ReadonlySet<EvaluatorFailureCause> = new Set([
  "evaluator_out_of_credit",
  "evaluator_credits_used_up",
  "evaluator_gateway_budget_reached",
]);

/** A passing provider failure, retried later by the queue rather than inside the job's slot. */
function judgeProviderUnavailable({
  cause,
  failure,
  provider,
}: {
  cause: AiCallFailedError;
  failure: EvaluatorFailure;
  provider: string;
}): EvaluatorExecutionError {
  const message = SAYS_WHY.has(failure.cause)
    ? failure.hint
    : "The judge model could not be reached";
  return new EvaluatorExecutionError(providerErrorTextOf({ provider, text: message }), {
    httpStatus: 503,
    retryable: true,
    reasons: [cause],
  });
}

/** The fields a refused verdict broke, e.g. a label outside the categories; names, never values. */
function schemaRefusalOf({
  failure,
  error,
}: {
  failure: EvaluatorFailure;
  error: AiCallFailedError;
}): string {
  if (failure.cause !== "evaluator_no_verdict") return "";
  const fields = /tool schema accepts \((.+)\)$/.exec(error.originalErrorMessage)?.[1];
  return fields ? ` What the judge got wrong: ${fields}.` : "";
}

export class EvaluationJudgeFailureService {
  static create(): EvaluationJudgeFailureService {
    return new EvaluationJudgeFailureService();
  }

  private constructor() {}

  /** The error result a failed judge call records, or the retryable refusal a queued one throws. */
  resultOf({
    error,
    queued,
    projectId,
    model,
  }: {
    error: unknown;
    queued: boolean;
    projectId: string;
    model: string | undefined;
  }): CausedEvaluationResult {
    if (AiContentFilteredError.is(error)) {
      const provider = judgeProviderNameOf(error.model ?? model);
      const text = evaluatorFailureHintOf("evaluator_content_filtered");
      const details = providerErrorTextOf({ provider, text });
      return {
        status: "error",
        error_type: "JudgeCallFailed",
        details,
        traceback: [],
        reason: "evaluator_content_filtered",
      };
    }
    if (!AiCallFailedError.is(error)) throw error;
    const failure = evaluatorFailureOf(error.originalErrorMessage);
    const isProviders = !NOT_THE_PROVIDERS.has(failure.cause);
    const provider = isProviders ? judgeProviderNameOf(error.model ?? model) : "";
    const retryable = error.retryable && !SPENT.has(failure.cause);
    if (queued && retryable) throw judgeProviderUnavailable({ cause: error, failure, provider });
    // A provider's text can echo a key or the judged content: neither the run nor the log keeps it.
    const reference = generate("evaluation").toString();
    const { providerStatus } = error;
    logger.warn(
      { projectId, reference, cause: failure.cause, model: error.model ?? model, providerStatus },
      "The LLM judge's model call failed",
    );
    const text = failure.cause === "evaluator_error" ? UNNAMED_FAILURE : failure.hint;
    const named = providerErrorTextOf({ provider, text });
    const details = `${named}${schemaRefusalOf({ failure, error })} (reference ${reference})`;
    return {
      status: "error",
      error_type: "JudgeCallFailed",
      details,
      traceback: [],
      reason: failure.cause,
      ...(error.costUsd !== undefined ? { cost: { currency: "USD", amount: error.costUsd } } : {}),
    };
  }
}
