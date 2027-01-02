/**
 * Maps an Instant Evals judgement back to the result shape an LLM judge returns today
 * (ADR-174 decisions 3 to 7).
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import {
  INSTANT_EVAL_LIMIT_REACHED_CODE,
  JUDGE_WITHOUT_ANSWERS_CODE,
  LANGWATCH_JUDGE_NOT_SET_UP_CODE,
  LANGWATCH_JUDGE_OFF_CODE,
} from "@langwatch/evaluation-contract";
import type {
  EvaluationResult,
  EvaluationResultError,
  EvaluationResultSkipped,
  Money,
  SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import {
  INSTANT_EVAL_SKIP_REASONS,
  type InstantEvalJudgeRefusalCode,
  type InstantEvalJudgeRouting,
  type InstantEvalJudgement,
  type InstantEvalTextFitting,
  type InstantEvalVerdict,
} from "@langwatch/instant-eval-judge-contract";

import type { CausedEvaluationResult } from "./evaluation-failure-cause.rules.ts";
import {
  INSTANT_EVAL_JUDGE_QUESTION_ID,
  scoreOnJudgeRange,
  type InstantEvalJudge,
} from "./instant-eval-judge-question.rules.ts";

/** `passed` on a boolean judge: the probability of true against this. */
const BOOLEAN_THRESHOLD = 0.5;

/**
 * Every reason Instant Evals answers a judge without a verdict: the classifier's own, plus the two
 * the evaluation decides before calling it (nothing mapped, a guardrail's stream chunk).
 */
const INSTANT_EVAL_JUDGE_SKIP_REASONS = [
  ...INSTANT_EVAL_SKIP_REASONS,
  "nothing_to_judge",
  "guardrail_stream_chunk",
] as const;

type InstantEvalJudgeSkipReason = (typeof INSTANT_EVAL_JUDGE_SKIP_REASONS)[number];

/** The trace's own shape, never an outage, so these do not fire alerts. */
const SKIPPED_REASONS: ReadonlySet<InstantEvalJudgeSkipReason> = new Set([
  "classifier_input_too_large",
  "nothing_to_judge",
  "guardrail_stream_chunk",
]);

export function instantEvalJudgeResult({
  judge,
  judgement,
  priceUsd,
  fitting,
}: {
  judge: InstantEvalJudge;
  judgement: InstantEvalJudgement;
  priceUsd: number;
  /** The cut the request builder made before the judge saw the text, if any. */
  fitting?: InstantEvalTextFitting | undefined;
}): SingleEvaluationResult {
  const result = verdictResultOf({ judge, judgement, priceUsd });
  if (result.status !== "processed") return billedSkipOf({ result, priceUsd });
  const { textFitting } = chainedFittingFieldOf({
    input: fitting,
    judge: judgement.textFitting,
  });
  return withNoticesOf({ result, routing: judgement.routing, textFitting });
}

/**
 * The one place a processed result is told how it was judged: routed, and from a cut input. The
 * cut is said in words and as numbers; the verdict stands as it was.
 */
function withNoticesOf({
  result,
  routing,
  textFitting,
}: {
  result: EvaluationResult;
  routing?: InstantEvalJudgeRouting | undefined;
  textFitting?: InstantEvalTextFitting | undefined;
}): EvaluationResult {
  const details = routing ? `${answerOf(result)}. ${routedLine(routing)}` : (result.details ?? "");
  if (!textFitting) return routing ? { ...result, details } : result;
  return {
    ...result,
    details: `${details}. ${fittedLine(textFitting)}`,
    raw_response: {
      input_fitted: {
        original_tokens: textFitting.originalTokens,
        fitted_tokens: textFitting.fittedTokens,
      },
    },
  };
}

/**
 * The caller's loss over both cuts: the request builder's, then the judge's own on the text the
 * builder left. Chained, the text went from the builder's original to the judge's fitted size; a
 * single cut is reported as it is.
 */
function chainedFittingFieldOf({
  input,
  judge,
}: {
  input: InstantEvalTextFitting | undefined;
  judge: InstantEvalTextFitting | undefined;
}): { textFitting?: InstantEvalTextFitting } {
  if (input && judge) {
    const originalTokens = Math.max(input.originalTokens, judge.originalTokens);
    return {
      textFitting: {
        originalTokens,
        fittedTokens: Math.min(input.fittedTokens, judge.fittedTokens),
      },
    };
  }
  const single = input ?? judge;
  return single ? { textFitting: single } : {};
}

/** The words that tell a caller the judge read a shortened input. */
function fittedLine({ originalTokens, fittedTokens }: InstantEvalTextFitting): string {
  return `The input was too long and was shortened from about ${originalTokens} to about ${fittedTokens} tokens before judging, so facts in the cut part were not seen`;
}

/**
 * A monitor's kept verdict served again (ADR-189 section 5): today's shape, without a cost, since
 * nothing was judged and nothing is billed. The request's own cut is told as on the first result;
 * a cut the judge made itself is not kept (instant-eval-results.feature).
 */
export function instantEvalRecalledResultOf({
  judge,
  verdict,
  fitting,
}: {
  judge: InstantEvalJudge;
  verdict: InstantEvalVerdict;
  /** The cut the request builder made to the same text, if any. */
  fitting?: InstantEvalTextFitting | undefined;
}): SingleEvaluationResult {
  const recalled = { ...verdict, questionId: INSTANT_EVAL_JUDGE_QUESTION_ID };
  const result = verdictResultOf({
    judge,
    judgement: { verdicts: [recalled], inputTokens: 0, isTextTruncated: false },
  });
  if (result.status !== "processed") return result;
  return withNoticesOf({ result, textFitting: fitting });
}

/**
 * Legs paid before a stop are billed (ADR-190 decision 3), so a skip or an error carries that
 * price; the cost readers take it from any status (`billedCostOf`).
 */
function billedSkipOf({
  result,
  priceUsd,
}: {
  result: EvaluationResultSkipped | EvaluationResultError;
  priceUsd: number;
}): SingleEvaluationResult {
  if (priceUsd <= 0) return result;
  const billed: (EvaluationResultSkipped | EvaluationResultError) & { cost: Money } = {
    ...result,
    cost: { currency: "USD", amount: priceUsd },
  };
  return billed;
}

/**
 * A routed judgement names the product and how many questions escalated, never a route table
 * backend id; `answeredBy` stays on the judgement only (ADR-190 decision 10, amended).
 */
function routedLine({ escalated }: InstantEvalJudgeRouting): string {
  const escalation = escalated > 0 ? `, ${escalated} escalated` : "";
  return `LangWatch Judge${escalation}`;
}

function verdictResultOf({
  judge,
  judgement,
  priceUsd,
}: {
  judge: InstantEvalJudge;
  judgement: InstantEvalJudgement;
  /** Absent for a recalled verdict, which costs nothing and records no cost row. */
  priceUsd?: number | undefined;
}): SingleEvaluationResult {
  if (judgement.skippedReason) return instantEvalSkipResultOf(judgement.skippedReason);
  const verdict = judgement.verdicts.find(
    ({ questionId }) => questionId === INSTANT_EVAL_JUDGE_QUESTION_ID,
  );
  if (!verdict) return instantEvalSkipResultOf("classifier_failed");
  const cost = priceUsd === undefined ? {} : { cost: { currency: "USD", amount: priceUsd } };

  switch (judge.evaluatorType) {
    case "langevals/llm_boolean": {
      // No probability is no answer, as runs read it; never a confident false.
      const { probability } = verdict;
      if (probability === undefined) return instantEvalSkipResultOf("classifier_failed");
      const passed = probability >= BOOLEAN_THRESHOLD;
      const confidence = passed ? probability : 1 - probability;
      return {
        status: "processed",
        passed,
        score: passed ? 1 : 0,
        details: confidenceLine({ answer: String(passed), confidence }),
        ...cost,
      };
    }
    case "langevals/llm_score": {
      if (verdict.score === undefined) return instantEvalSkipResultOf("classifier_failed");
      const score = scoreOnJudgeRange({ answer: verdict.score, range: judge.settings });
      return {
        status: "processed",
        score,
        details: `${INSTANT_EVALS_PREFIX}${roundForDetails(score)}`,
        ...cost,
      };
    }
    case "langevals/llm_category": {
      // The classifier names the most likely option itself.
      const { label } = verdict;
      if (label === undefined) return instantEvalSkipResultOf("classifier_failed");
      const confidence = verdict.probabilities?.[label] ?? 0;
      return {
        status: "processed",
        label,
        details: confidenceLine({ answer: label, confidence }),
        ...cost,
      };
    }
  }
}

/**
 * The one place a reason Instant Evals did not judge is worded: skipped with its code beside the
 * sentence, or an error that alerts.
 */
export function instantEvalSkipResultOf(
  reason: InstantEvalJudgeSkipReason,
): CausedEvaluationResult {
  if (reason === "nothing_to_judge") {
    return { status: "skipped", details: "No content to evaluate", reason };
  }
  if (SKIPPED_REASONS.has(reason)) {
    return {
      status: "skipped",
      details: `Instant Evals skipped this evaluation: ${reason}`,
      reason,
    };
  }
  const message = NEXT_STEPS[reason];
  return errorResultOf({ code: reason, ...(message ? { message } : {}) });
}

/** What a result without its model's name starts with; stored results keep it. */
export const INSTANT_EVALS_PREFIX = "Instant Evals: ";

/** The answer where the model is named after it: a category stays as the member wrote it. */
function answerOf({ details, passed }: EvaluationResult): string {
  const answer = (details ?? "").replace(INSTANT_EVALS_PREFIX, "");
  const isTrueOrFalse = typeof passed === "boolean";
  return isTrueOrFalse ? `${answer.charAt(0).toUpperCase()}${answer.slice(1)}` : answer;
}

/** What to do about a decision model that did not answer; never the provider's words (ADR-182). */
const NEXT_STEPS: Partial<Record<InstantEvalJudgeSkipReason, string>> = {
  classifier_key_invalid:
    "The decision model's key is missing, switched off or refused. Check it in Settings > Model Providers.",
  classifier_not_configured:
    "No decision model is set up to judge this, or its model or Azure deployment name was not found. Check it in Settings > Model Providers.",
  classifier_rate_limited: "The decision model is rate limited. Wait a moment and retry.",
  classifier_hosted_limit_reached:
    "LangWatch reached its own spending limit for this model. This is on LangWatch's side: nothing in this project needs to change. Retry later.",
  classifier_provider_unavailable: "The decision model's provider is unavailable. Retry later.",
  classifier_timed_out: "No model answered this guardrail check in time. Retry.",
  classifier_failed:
    "The classifier refused or could not read this text. Retry; if it keeps failing, pick another decision model in Settings > Model Providers.",
};

/** What a paying organization at the $1 limit reads: never an upgrade (ADR-174 decision 19). */
const LIMIT_REACHED_MESSAGE =
  "This organization reached its Instant Evals limit. To keep judging, pick another model for this judge or contact LangWatch.";

/**
 * A refused judge call, returned as an error naming its code so it is never read as a skip. A
 * paying organization's $1 refusal is stored under its own code, so no surface offers an upgrade.
 */
export function instantEvalRefusalResultOf({
  code,
  message,
  isPaying = false,
}: {
  code: InstantEvalJudgeRefusalCode;
  message: string;
  isPaying?: boolean;
}): SingleEvaluationResult {
  if (code === "instant_eval_free_budget_exhausted" && isPaying) {
    return errorResultOf({ code: INSTANT_EVAL_LIMIT_REACHED_CODE, message: LIMIT_REACHED_MESSAGE });
  }
  return errorResultOf({ code, message });
}

/** A judge on LangWatch Judge (preview) where the organization no longer has it. */
export function langWatchJudgeOffResultOf(): SingleEvaluationResult {
  return langWatchJudgeStopOf({
    code: LANGWATCH_JUDGE_OFF_CODE,
    why: "is not turned on for this organization",
  });
}

/** A category judge with no named answer: there is nothing the model could pick. */
export function judgeWithoutAnswersResultOf(): SingleEvaluationResult {
  return errorResultOf({
    code: JUDGE_WITHOUT_ANSWERS_CODE,
    message: "This judge has no answers to choose from. Give it at least one answer with a name.",
  });
}

function langWatchJudgeStopOf({ code, why }: { code: string; why: string }): EvaluationResultError {
  return errorResultOf({
    code,
    message: `LangWatch Judge (preview) ${why}. Pick another model for this judge or contact LangWatch.`,
  });
}

function errorResultOf({
  code,
  message,
}: {
  code: string;
  message?: string;
}): EvaluationResultError {
  const reason = `Instant Evals could not judge this trace: ${code}`;
  return {
    status: "error",
    error_type: code,
    details: message ? `${reason}. ${message}` : reason,
    traceback: [],
  };
}

function confidenceLine({ answer, confidence }: { answer: string; confidence: number }): string {
  return `${INSTANT_EVALS_PREFIX}${answer}, ${Math.round(confidence * 100)}% confident`;
}

function roundForDetails(score: number): number {
  return Math.round(score * 100) / 100;
}

/** A verdict with the files its judge did not read named after its details. */
export function withUnreadNote({
  result,
  note,
}: {
  result: SingleEvaluationResult;
  note: string;
}): SingleEvaluationResult {
  if (!note || result.status !== "processed") return result;
  return { ...result, details: [result.details, note].filter(Boolean).join("\n\n") };
}

/** What a judge that did not answer says first; a provider's own model is named in front of it. */
const STOPPED_JUDGE = /^Instant Evals(?= (?:could not judge|skipped) this (?:trace|evaluation): )/;

/** A stop of LangWatch Judge or LangWatch Evals, worded with that model's name. */
export function withStoppedJudgeNamed({
  result,
  isRoutable,
  isLangWatchJudge,
}: {
  result: SingleEvaluationResult;
  isRoutable: boolean;
  isLangWatchJudge: boolean;
}): SingleEvaluationResult {
  if (
    isLangWatchJudge &&
    result.status === "error" &&
    result.error_type === "classifier_not_configured"
  ) {
    const { error_type, details } = langWatchJudgeStopOf({
      code: LANGWATCH_JUDGE_NOT_SET_UP_CODE,
      why: "is not set up to answer this yet",
    });
    return { ...result, error_type, details: details?.replace(STOPPED_JUDGE, "LangWatch Judge") };
  }
  const isNamed = isRoutable || isLangWatchJudge;
  if (!isNamed || result.status === "processed" || !result.details) return result;
  const name = langWatchModelNameOf({ isRoutable, isLangWatchJudge }).replace(" (preview)", "");
  return { ...result, details: result.details.replace(STOPPED_JUDGE, name) };
}

/** The LangWatch model the judge picked, as the customer reads its name. */
export function langWatchModelNameOf({
  isRoutable,
  isLangWatchJudge,
}: {
  isRoutable: boolean;
  isLangWatchJudge: boolean;
}): string {
  if (isLangWatchJudge) return "LangWatch Judge (preview)";
  return isRoutable ? "LangWatch Evals (preview)" : "LangWatch Instant (preview)";
}
