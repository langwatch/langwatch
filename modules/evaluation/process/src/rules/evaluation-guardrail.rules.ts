/**
 * What the evaluate API's guardrail mode answers when its evaluator could not run.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import { PII_DETECTION_EVALUATOR } from "@langwatch/evaluator-contract";

/** Privacy checks the API never passes unchecked: an unread PII text is not let through. */
const FAIL_CLOSED_GUARDRAILS: ReadonlySet<string> = new Set([PII_DETECTION_EVALUATOR]);

/**
 * Whether a guardrail whose evaluator errored answers `passed: true`. Most do, so a judge outage
 * does not block the caller's traffic; PII detection answers false (ADR-213, v4).
 */
export function guardrailPassesWhenUnrun({ evaluatorType }: { evaluatorType: string }): boolean {
  return !FAIL_CLOSED_GUARDRAILS.has(evaluatorType);
}
