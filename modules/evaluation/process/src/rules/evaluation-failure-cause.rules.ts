/**
 * The cause a failed or skipped run is stored with, set by the place that failed. Message text is
 * read only for langevals and provider errors.
 * Spec: modules/evaluation/specs/evaluator-error-taxonomy.feature
 */
import {
  evaluatorResultCauseOf,
  storedFailureCauseOf,
  type EvaluatorFailureCause,
} from "@langwatch/evaluation-contract";
import { evaluatorEngineNameOf, type SingleEvaluationResult } from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";

import { decisionReasonFieldOf } from "./evaluation-decision-questions.rules.ts";

/** An evaluator's result with the cause or skip code its judge named beside the sentence. */
export type CausedEvaluationResult = SingleEvaluationResult & { reason?: string | undefined };

/** The refusals whose code alone names the cause. */
const CAUSE_OF_CODE: ReadonlyMap<string, EvaluatorFailureCause> = new Map([
  ["model_not_configured", "evaluator_model_disabled"],
  ["model_provider_disabled", "evaluator_model_disabled"],
  ["model_provider_unavailable", "evaluator_model_disabled"],
  ["evaluator_input_too_large", "evaluator_input_too_large"],
  ["evaluator_missing_field", "evaluator_missing_field"],
  ["evaluator_not_found", "evaluator_not_found"],
  ["trace_not_evaluatable", "evaluator_trace_not_evaluatable"],
]);

/** The engines that run a customer's own code, whose errors are the customer's own words. */
const CUSTOMER_ENGINES: ReadonlySet<string> = new Set(["code", "workflow"]);

function configCauseOf(meta: Record<string, unknown>): EvaluatorFailureCause | undefined {
  if (meta.reason === "model_not_enabled") return "evaluator_model_disabled";
  return typeof meta.field === "string" ? "evaluator_missing_field" : undefined;
}

/** The cause a thrown failure names by its code or engine; undefined when only its text can. */
export function thrownFailureCauseOf({
  error,
  engine,
  evaluatorType,
}: {
  error: unknown;
  engine: { kind: string } | null | undefined;
  evaluatorType: string;
}): EvaluatorFailureCause | undefined {
  if (HandledError.isHandled(error)) {
    const named =
      error.code === "evaluator_config_error"
        ? configCauseOf(error.meta)
        : CAUSE_OF_CODE.get(error.code);
    if (named) return named;
  }
  return CUSTOMER_ENGINES.has(evaluatorEngineNameOf({ engine, evaluatorType }))
    ? "evaluator_error"
    : undefined;
}

/** What a result stores as its `Reason`: a judge's reason code, an error's cause, a skip's code. */
export function resultReasonFieldOf(result: SingleEvaluationResult): { reason?: string } {
  if (result.status === "processed") return decisionReasonFieldOf(result);
  const reason =
    result.status === "error"
      ? storedFailureCauseOf({ details: result.details, cause: evaluatorResultCauseOf(result) })
      : (result as CausedEvaluationResult).reason;
  return reason === undefined ? {} : { reason };
}
