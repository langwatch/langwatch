/**
 * When a run of an exact check or a code evaluator could not work on this server at all (ADR-292).
 * @see modules/evaluation/specs/exact-checks-on-code-engine.feature
 */
import {
  codeUnavailabilityOf,
  EXACT_CHECK_ENGINE_UNAVAILABLE,
  EXACT_CHECK_UNAVAILABLE_TEXTS,
  type ExactCheckUnavailability,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";

const LIBRARY_MISSING =
  /^ModuleNotFoundError: No module named '(sqlglot|markdown|jsonschema|rapidfuzz)'/;

/** Why the failed run could not have worked on this server, or "ran" for any other failure. */
export function exactCheckFailureKindOf(
  error: { type: string; message: string } | undefined,
): ExactCheckUnavailability | "ran" {
  if (!error) return "ran";
  const kind = codeUnavailabilityOf(error);
  if (kind !== "started") return kind;
  return LIBRARY_MISSING.test(error.message) ? "library_missing" : "ran";
}

/** The error of a check that cannot run on this server; its details say why, never the texts. */
export const exactCheckUnavailableResultOf = (
  reason: ExactCheckUnavailability,
): SingleEvaluationResult => ({
  status: "error",
  error_type: EXACT_CHECK_ENGINE_UNAVAILABLE,
  details: EXACT_CHECK_UNAVAILABLE_TEXTS[reason],
  traceback: [],
});
