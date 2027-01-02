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
  recoveryDisabled,
}: {
  rows: readonly (MonitorModelSettings & { projectId: string })[];
  models: readonly string[];
  recoveryDisabled: boolean;
}): MonitorModelCount[] {
  const counts = new Map<string, MonitorModelCount>();
  for (const row of rows) {
    const { models: named, isOwn } = monitorModelsOf({ ...row, recoveryDisabled });
    for (const model of named.filter((name) => isOwn && models.includes(name))) {
      const { projectId } = row;
      const key = `${model} ${projectId}`;
      counts.set(key, { model, projectId, monitors: (counts.get(key)?.monitors ?? 0) + 1 });
    }
  }
  return [...counts.values()];
}

/** Whether a monitor's own settings name one of the models, nested or at their top level. */
export function namesOwnModel({
  parameters,
  models,
}: {
  parameters: unknown;
  models: readonly string[];
}): boolean {
  const own: Record<string, unknown> = { ...Object(parameters) };
  const nested: Record<string, unknown> = { ...Object(own.settings) };
  return [own.model, own.embeddings_model, nested.model, nested.embeddings_model].some(
    (model) => typeof model === "string" && models.includes(model),
  );
}

/** A monitor whose own settings name a model, and the saved evaluator that may come first. */
export type MonitorOwnModelRow = MonitorModelSettings &
  Pick<MonitorModelRun, "projectId" | "evaluatorId" | "evaluatorLabel">;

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
    monitorId: row.monitorId,
    name: row.name,
    hasQuery: row.hasQuery,
    projectId: row.projectId,
    evaluatorId: row.evaluatorId,
    evaluatorLabel: row.evaluatorLabel,
    isGuardrail: row.executionMode === "AS_GUARDRAIL",
    isOnOwnSettings: isOwn,
    ownModels: isOwn ? named.filter((model) => models.includes(model)) : [],
  };
}
