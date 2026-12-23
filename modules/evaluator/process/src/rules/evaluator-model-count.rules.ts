import { type EvaluatorModelCount, evaluatorModelsOf } from "@langwatch/evaluator-contract";

/** Evaluators whose settings name one of the models, counted per model and project. */
export function countEvaluatorsByModel({
  rows,
  models,
}: {
  rows: readonly { projectId: string; type: string; config: unknown }[];
  models: readonly string[];
}): EvaluatorModelCount[] {
  const counts = new Map<string, EvaluatorModelCount>();
  for (const { projectId, type, config } of rows) {
    for (const model of evaluatorModelsOf({ type, config })) {
      if (!models.includes(model)) continue;
      const key = `${model} ${projectId}`;
      counts.set(key, { model, projectId, evaluators: (counts.get(key)?.evaluators ?? 0) + 1 });
    }
  }
  return [...counts.values()];
}
