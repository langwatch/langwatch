/**
 * What the evaluate API's guardrail mode answers when its evaluator could not run.
 * @see modules/evaluation/specs/pii-evaluator-on-model.feature
 * @see modules/evaluation/specs/language-detection.feature
 */
import { LANGUAGE_DETECTION, PII_DETECTION_EVALUATOR } from "@langwatch/evaluator-contract";

/** Checks the API never passes unread: a PII text, or a reply whose language was not judged. */
const FAIL_CLOSED_GUARDRAILS: ReadonlySet<string> = new Set([
  PII_DETECTION_EVALUATOR,
  LANGUAGE_DETECTION,
]);

/**
 * Whether a guardrail whose evaluator errored answers `passed: true`. Most do, so a judge outage
 * does not block the caller's traffic; PII detection (ADR-213) and language detection (ADR-286)
 * answer false.
 */
export function guardrailPassesWhenUnrun({ evaluatorType }: { evaluatorType: string }): boolean {
  return !FAIL_CLOSED_GUARDRAILS.has(evaluatorType);
}
