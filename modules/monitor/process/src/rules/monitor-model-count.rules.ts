import {
  type MonitorModelCount,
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
