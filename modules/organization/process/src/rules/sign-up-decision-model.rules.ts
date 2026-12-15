/**
 * Reading the decision model's verdict (ADR-223 decision 6). Spec:
 * specs/auth/sign-up-screening.feature
 */
import type { InstantEvalVerdict } from "@langwatch/instant-eval-judge-contract";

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
