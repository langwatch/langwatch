/**
 * Reading the decision model's verdict (ADR-223 decision 6). Spec:
 * specs/auth/sign-up-screening.feature
 */
import type {
  InstantEvalSkipReason,
  InstantEvalVerdict,
} from "@langwatch/instant-eval-judge-contract";

/**
 * Why a gateway refusal gives no answer, as the service reads skips: a spent rate or budget is a
 * cap; a refused key, a relayed 402 and an outage are failures of ours; a 404 is a route or alias
 * the gateway lacks, a fault, never a model the account lacks.
 */
export function signUpGatewayFailureOf({
  status,
  isBudgetExceeded,
}: {
  status: number;
  isBudgetExceeded: boolean;
}): InstantEvalSkipReason {
  if (status === 429 || (status === 402 && isBudgetExceeded)) return "classifier_rate_limited";
  if (status === 401 || status === 402 || status === 403) return "classifier_key_invalid";
  if (status >= 500) return "classifier_provider_unavailable";
  return "classifier_failed";
}

/** Only the gateway's own error type is read off a refusal, never its message. */
export function isGatewayBudgetRefusal(body: unknown): boolean {
  if (typeof body !== "object" || body === null || !("error" in body)) return false;
  const { error } = body;
  return typeof error === "object" && error !== null && "type" in error
    ? error.type === "budget_exceeded"
    : false;
}

/** The verdict a refuse probability gives: both options' probabilities and the likelier label. */
export function signUpVerdictOf({
  questionId,
  refuseProbability,
}: {
  questionId: string;
  refuseProbability: number;
}): InstantEvalVerdict {
  return {
    questionId,
    label: refuseProbability >= 0.5 ? "refuse" : "allow",
    probabilities: { allow: 1 - refuseProbability, refuse: refuseProbability },
  };
}

/**
 * The classifier's probability of refuse; one with a label and no probabilities is read as
 * certain, and one naming only allow as its complement.
 */
export function refuseProbabilityOf(verdict: InstantEvalVerdict): number {
  const probabilities = verdict.probabilities;
  if (probabilities?.refuse !== undefined) return probabilities.refuse;
  if (probabilities?.allow !== undefined) return 1 - probabilities.allow;
  return verdict.label === "refuse" ? 1 : 0;
}
