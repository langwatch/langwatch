import {
  type WorkflowModelCount,
  type WorkflowShuttingDownModels,
  workflowModelsOf,
} from "@langwatch/workflow-contract";

/** Workflows that run one of the models, per model and project; one with two versions is one. */
export function countWorkflowsByModel({
  versions,
  models,
}: {
  versions: readonly { workflowId: string; projectId: string; dsl: unknown }[];
  models: readonly string[];
}): WorkflowModelCount[] {
  const found = new Map<string, { model: string; projectId: string; ids: Set<string> }>();
  for (const { workflowId, projectId, dsl } of versions) {
    const named = workflowModelsOf(dsl);
    for (const model of models.filter((name) => named.has(name))) {
      const key = `${model} ${projectId}`;
      const { ids } = found.get(key) ?? { ids: new Set<string>() };
      found.set(key, { model, projectId, ids: ids.add(workflowId) });
    }
  }
  return [...found.values()].map(({ ids, ...count }) => ({ ...count, workflows: ids.size }));
}

/** Which of the models each version runs, for the versions that run one. */
export function runningModelsOf({
  versions,
  models,
}: {
  versions: readonly { workflowId: string; dsl: unknown }[];
  models: readonly string[];
}): WorkflowShuttingDownModels[] {
  return versions.flatMap(({ workflowId, dsl }) => {
    const named = workflowModelsOf(dsl);
    const running = models.filter((model) => named.has(model));
    return running.length > 0 ? [{ workflowId, models: running }] : [];
  });
}
