import {
  type WorkflowModelCount,
  type WorkflowModelUse,
  type WorkflowShuttingDownModels,
  workflowModelsOf,
} from "@langwatch/workflow-contract";

/** A version a workflow runs, with the parts of its graph that can name a model. */
export type WorkflowVersionOnModels = Readonly<{
  versionId: string;
  workflowId: string;
  projectId: string;
  name: string;
  dsl: unknown;
}>;

/** Workflows that run one of the models, per model; one with two versions on it is one. */
export function findWorkflowsOnModels({
  versions,
  models,
  pinnedVersionIds,
}: {
  versions: readonly WorkflowVersionOnModels[];
  models: readonly string[];
  pinnedVersionIds: readonly string[];
}): WorkflowModelUse[] {
  const found = new Map<string, WorkflowModelUse>();
  const pinned = new Set(pinnedVersionIds);
  for (const { versionId, workflowId, projectId, name, dsl } of versions) {
    const named = workflowModelsOf(dsl);
    for (const model of models.filter((candidate) => named.has(candidate))) {
      const key = `${model} ${workflowId}`;
      const isPinned = pinned.has(versionId) || (found.get(key)?.isPinned ?? false);
      found.set(key, { model, projectId, workflowId, name, isPinned });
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
