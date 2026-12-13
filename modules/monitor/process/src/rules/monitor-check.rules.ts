/**
 * How a monitor save checks its check type: built-in evaluators against their settings schema,
 * the deterministic query engine (ADR-247) against its settings, the rest on their type alone.
 */
import {
  AVAILABLE_EVALUATORS,
  evaluatorsSchema,
  type EvaluatorTypes,
  QUERY_EVALUATOR_TYPE,
  querySettingsSchema,
} from "@langwatch/evaluator-contract";
import {
  MonitorCheckSettingsInvalidError,
  MonitorCheckTypeUnknownError,
} from "@langwatch/monitor-contract";

export type MonitorCheckKind = "built_in" | "query" | "type_only" | "unknown";

export function monitorCheckKindOf(checkType: string): MonitorCheckKind {
  if (checkType === QUERY_EVALUATOR_TYPE) return "query";
  const isTypeOnly =
    checkType === "workflow" || checkType.startsWith("code/") || checkType.startsWith("custom/");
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
    kind === "query"
      ? querySettingsSchema.safeParse(parameters ?? {})
      : evaluatorsSchema.shape[checkType as EvaluatorTypes].shape.settings.safeParse(parameters);
  if (!settings.success) throw new MonitorCheckSettingsInvalidError(checkType, settings.error);
}
