import {
  type MonitorModelCount,
  type MonitorModelRun,
  type MonitorModelSettings,
  monitorModelsOf,
} from "@langwatch/monitor-contract";

/** Monitors whose own settings run one of the models, counted per model and project. */
export function countMonitorsByOwnModel({
  rows,
  models,
}: {
  rows: readonly (MonitorModelSettings & { projectId: string })[];
  models: readonly string[];
}): MonitorModelCount[] {
  const counts = new Map<string, MonitorModelCount>();
  for (const row of rows) {
    const { models: named, isOwn } = monitorModelsOf(row);
    for (const model of named.filter((name) => isOwn && models.includes(name))) {
      const { projectId } = row;
      const key = `${model} ${projectId}`;
      counts.set(key, { model, projectId, monitors: (counts.get(key)?.monitors ?? 0) + 1 });
    }
  }
  return [...counts.values()];
}

/** A monitor with its settings, and its saved evaluator's, that say which model it runs. */
export type MonitorModelRunRow = MonitorModelSettings &
  Omit<MonitorModelRun, "isGuardrail" | "isOnOwnSettings" | "ownModels"> & {
    executionMode: string;
  };

/** The monitor as staff read which model it runs, keeping only the asked models. */
export function monitorModelRunOf({
  row,
  models,
  recoveryDisabled,
}: {
  row: MonitorModelRunRow;
  models: readonly string[];
  recoveryDisabled: boolean;
}): MonitorModelRun {
  const { models: named, isOwn } = monitorModelsOf({ ...row, recoveryDisabled });
  return {
    projectId: row.projectId,
    evaluatorId: row.evaluatorId,
    evaluatorLabel: row.evaluatorLabel,
    isGuardrail: row.executionMode === "AS_GUARDRAIL",
    isOnOwnSettings: isOwn,
    ownModels: isOwn ? named.filter((model) => models.includes(model)) : [],
  };
}
