/**
 * What the evaluate API's guardrail mode answers when its evaluator could not run.
 * @see modules/evaluation/specs/pii-evaluator-on-model.feature
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import type { EvaluatorFailureCause } from "@langwatch/evaluation-contract";
import { isRetiredEvaluatorType, PII_DETECTION_EVALUATOR } from "@langwatch/evaluator-contract";

/**
 * Whether a guardrail whose evaluator errored answers `passed: true`. Most do, so a judge outage
 * does not block traffic. One that ran out of time, or whose code got no free slot (ADR-282),
 * does not, and neither do PII detection (ADR-213) and a retired id (ADR-286).
 */
export function guardrailPassesWhenUnrun({
  evaluatorType,
  kind,
  cause,
}: {
  evaluatorType: string;
  /** Why the evaluator gave no verdict. */
  kind: string;
  cause: EvaluatorFailureCause;
}): boolean {
  if (kind === "evaluator_timeout" || cause === "evaluator_busy") return false;
  return evaluatorType !== PII_DETECTION_EVALUATOR && !isRetiredEvaluatorType(evaluatorType);
}

/** Whether a guardrail whose evaluator skipped passes: a retired id's was not judged (ADR-286). */
export function guardrailPassesWhenSkipped({ evaluatorType }: { evaluatorType: string }): boolean {
  return !isRetiredEvaluatorType(evaluatorType);
}
