/**
 * The `error_type` each LangWatch engine names a failed run with, set where the run failed. A
 * reader files a failure by these, never by the message a customer's own code wrote.
 */

/** The error types a code engine run records, one per way it can fail (ADR-242). */
export const CODE_ENGINE_ERROR_TYPES = {
  variableMissing: "CodeVariableMissing",
  syntax: "CodeSyntaxError",
  timeout: "CodeTimeout",
  raised: "CodeRaised",
  resultInvalid: "CodeResultInvalid",
  engineFailed: "CodeEngineFailed",
} as const;

/** A code evaluator's failed run outside the code engine. */
export const CODE_EVALUATOR_ERROR_TYPE = "CODE_EVALUATOR_ERROR";

/** A workflow evaluator's failed run. */
export const WORKFLOW_ERROR_TYPE = "WORKFLOW_ERROR";
