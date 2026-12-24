import { type EvaluatorModelCount, evaluatorModelsOf } from "@langwatch/evaluator-contract";

/**
 * Evaluators whose settings name one of the models, counted per model and project. An evaluator
 * has a row for its latest settings and for each version a label points to, and counts once.
 */
export function countEvaluatorsByModel({
  rows,
  models,
}: {
  rows: readonly { id: string; projectId: string; type: string; config: unknown }[];
  models: readonly string[];
}): EvaluatorModelCount[] {
  const found = new Map<string, { model: string; projectId: string; ids: Set<string> }>();
  for (const { id, projectId, type, config } of rows) {
    for (const model of evaluatorModelsOf({ type, config })) {
      if (!models.includes(model)) continue;
      const key = `${model} ${projectId}`;
      const { ids } = found.get(key) ?? { ids: new Set<string>() };
      found.set(key, { model, projectId, ids: ids.add(id) });
    }
  }
  return [...found.values()].map(({ ids, ...count }) => ({ ...count, evaluators: ids.size }));
}
