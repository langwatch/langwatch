/**
 * Which `{% %}` tags monitors hold in a judge's prompt of their own, for staff reads (ADR-202).
 * Spec: modules/monitor/specs/monitor-prompt-conditions.feature
 */
import {
  resolveEvaluatorEffectiveSettings,
  resolveEvaluatorEngine,
} from "@langwatch/evaluation-contract";
import { judgePromptTagCountsOf } from "@langwatch/evaluator-contract";
import { monitorSettingsSchema, type MonitorPromptConditions } from "@langwatch/monitor-contract";

/** A monitor's own settings, and the saved evaluator whose settings would come first. */
export type MonitorPromptRow = {
  monitorId: string;
  projectId: string;
  enabled: boolean;
  checkType: string;
  parameters: unknown;
  evaluatorId: string | null;
  evaluatorLabel: string | null;
  evaluator: {
    id: string;
    type: string;
    config: unknown;
    engine?: unknown;
    workflowId?: string | null;
  } | null;
};

/** The monitor's tags; none when its saved evaluator's settings run, or it asks no LLM judge. */
export function findMonitorPromptConditions({
  row,
  recoveryDisabled,
}: {
  row: MonitorPromptRow;
  recoveryDisabled: boolean;
}): MonitorPromptConditions[] {
  const { monitorId, projectId, enabled, checkType, evaluator } = row;
  const parameters = monitorSettingsSchema.safeParse(row.parameters).data;
  const { source } = resolveEvaluatorEffectiveSettings({
    config: monitorSettingsSchema.safeParse(evaluator?.config).data,
    parameters,
    evaluatorRecordType: evaluator?.type,
    recoveryDisabled,
  });
  if (parameters === undefined || source !== "monitor-parameters") return [];
  const evaluatorType = evaluator
    ? resolveEvaluatorEngine({ config: evaluator.config, checkType, evaluator })
    : checkType;
  const tags = judgePromptTagCountsOf({ evaluatorType, settings: parameters });
  if (Object.values(tags).every((count) => count === 0)) return [];
  return [{ projectId, monitorId, enabled, tags }];
}
