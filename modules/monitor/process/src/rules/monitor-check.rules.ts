/**
 * How a monitor save checks its check type: built-in evaluators against their settings schema, the
 * rest on their type alone: query (ADR-247), topic clustering (ADR-262) and an agent judge
 * (ADR-293), whose settings the evaluator validates, and a retired evaluator (ADR-286).
 */
import {
  AGENT_JUDGE_EVALUATOR_TYPE,
  AVAILABLE_EVALUATORS,
  evaluatorsSchema,
  type EvaluatorTypes,
  isRetiredEvaluatorType,
  QUERY_EVALUATOR_TYPE,
  TOPIC_CLUSTERING_EVALUATOR_TYPE,
} from "@langwatch/evaluator-contract";
import {
  MonitorCheckSettingsInvalidError,
  MonitorCheckTypeUnknownError,
} from "@langwatch/monitor-contract";

export type MonitorCheckKind = "built_in" | "type_only" | "unknown";

export function monitorCheckKindOf(checkType: string): MonitorCheckKind {
  const isTypeOnly =
    checkType === AGENT_JUDGE_EVALUATOR_TYPE ||
    checkType === QUERY_EVALUATOR_TYPE ||
    checkType === TOPIC_CLUSTERING_EVALUATOR_TYPE ||
    checkType === "workflow" ||
    isRetiredEvaluatorType(checkType) ||
    checkType.startsWith("code/") ||
    checkType.startsWith("custom/");
  if (isTypeOnly) return "type_only";
  return AVAILABLE_EVALUATORS[checkType as EvaluatorTypes] === undefined ? "unknown" : "built_in";
}

/** Throws when the check cannot run: an unknown type, or settings its schema refuses. */
export function assertMonitorCheckRunnable({
  checkType,
  parameters,
}: {
  checkType: string;
  parameters: unknown;
}): void {
  const kind = monitorCheckKindOf(checkType);
  if (kind === "unknown") throw new MonitorCheckTypeUnknownError(checkType);
  if (kind === "type_only") return;
  const settings =
    evaluatorsSchema.shape[checkType as EvaluatorTypes].shape.settings.safeParse(parameters);
  if (!settings.success) throw new MonitorCheckSettingsInvalidError(checkType, settings.error);
}
