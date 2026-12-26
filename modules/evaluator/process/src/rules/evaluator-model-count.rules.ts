import {
  type EvaluatorModelCount,
  type EvaluatorModelUse,
  evaluatorModelsOf,
} from "@langwatch/evaluator-contract";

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

export type EvaluatorVersionRow = {
  id: string;
  projectId: string;
  type: string;
  config: unknown;
  isArchived: boolean;
  /** The label that points to this version; null for the evaluator's latest settings. */
  label: string | null;
};

/** Each evaluator and model it is saved on, with the labels that run the model and the others. */
export function findEvaluatorModelUses({
  rows,
  models,
}: {
  rows: readonly EvaluatorVersionRow[];
  models: readonly string[];
}): EvaluatorModelUse[] {
  const byEvaluator = new Map<string, EvaluatorVersionRow[]>();
  for (const row of rows) byEvaluator.set(row.id, [...(byEvaluator.get(row.id) ?? []), row]);
  return [...byEvaluator].flatMap(([evaluatorId, versions]) =>
    models.flatMap((model) => {
      const isOnModel = (row: EvaluatorVersionRow) => evaluatorModelsOf(row).includes(model);
      const on = versions.filter(isOnModel);
      const [first] = on;
      if (!first) return [];
      const labelsOf = (found: EvaluatorVersionRow[]) => found.flatMap(({ label }) => label ?? []);
      return [
        {
          model,
          projectId: first.projectId,
          evaluatorId,
          isArchived: first.isArchived,
          isLatest: on.some(({ label }) => label === null),
          labels: labelsOf(on),
          otherLabels: labelsOf(versions.filter((row) => !isOnModel(row))),
        },
      ];
    }),
  );
}
