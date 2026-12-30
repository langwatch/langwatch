import {
  type WorkflowModelCount,
  type WorkflowModelUse,
  workflowModelsOf,
} from "@langwatch/workflow-contract";

/** Workflows that run one of the models, per model; one with two versions on it is one. */
export function findWorkflowsOnModels({
  versions,
  models,
}: {
  versions: readonly { workflowId: string; projectId: string; name: string; dsl: unknown }[];
  models: readonly string[];
}): WorkflowModelUse[] {
  const found = new Map<string, WorkflowModelUse>();
  for (const { workflowId, projectId, name, dsl } of versions) {
    const named = workflowModelsOf(dsl);
    for (const model of models.filter((candidate) => named.has(candidate))) {
      found.set(`${model} ${workflowId}`, { model, projectId, workflowId, name });
    }
  }
  return [...found.values()];
}

/** The same workflows, counted per model and project. */
export function countWorkflowsByModel(uses: readonly WorkflowModelUse[]): WorkflowModelCount[] {
  const counts = new Map<string, WorkflowModelCount>();
  for (const { model, projectId } of uses) {
    const key = `${model} ${projectId}`;
    counts.set(key, { model, projectId, workflows: (counts.get(key)?.workflows ?? 0) + 1 });
  }
  return [...counts.values()];
}
