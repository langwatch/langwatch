/**
 * What the evaluate API's guardrail mode answers when its evaluator could not run.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import type { EvaluatorFailureCause } from "@langwatch/evaluation-contract";
import { PII_DETECTION_EVALUATOR } from "@langwatch/evaluator-contract";

/** Privacy checks the API never passes unchecked: an unread PII text is not let through. */
const FAIL_CLOSED_GUARDRAILS: ReadonlySet<string> = new Set([PII_DETECTION_EVALUATOR]);

/**
 * Whether a guardrail whose evaluator errored answers `passed: true`. Most do, so a judge outage
 * does not block the caller's traffic. One that ran out of time does not, nor one whose code got
 * no free slot (ADR-282), nor PII detection (ADR-213, v4).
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
  return !FAIL_CLOSED_GUARDRAILS.has(evaluatorType);
}
