/**
 * How a monitor save checks its check type: built-in evaluators against their settings schema,
 * the deterministic query engine (ADR-247) against its settings, the rest on their type alone.
 */
import {
  AVAILABLE_EVALUATORS,
  type EvaluatorTypes,
  QUERY_EVALUATOR_TYPE,
} from "@langwatch/evaluator-contract";

export type MonitorCheckKind = "built_in" | "query" | "type_only" | "unknown";

export function monitorCheckKindOf(checkType: string): MonitorCheckKind {
  if (checkType === QUERY_EVALUATOR_TYPE) return "query";
  const isTypeOnly =
    checkType === "workflow" || checkType.startsWith("code/") || checkType.startsWith("custom/");
  if (isTypeOnly) return "type_only";
  return AVAILABLE_EVALUATORS[checkType as EvaluatorTypes] === undefined ? "unknown" : "built_in";
}
