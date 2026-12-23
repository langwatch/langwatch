import type { EvaluatorModelCount } from "@langwatch/evaluator-contract";
import { z } from "zod";

const settingsModelSchema = z.object({ settings: z.object({ model: z.string() }) });

/** Evaluators whose settings name one of the models, counted per model and project. */
export function countEvaluatorsByModel({
  rows,
  models,
}: {
  rows: readonly { projectId: string; config: unknown }[];
  models: readonly string[];
}): EvaluatorModelCount[] {
  const counts = new Map<string, EvaluatorModelCount>();
  for (const { projectId, config } of rows) {
    const parsed = settingsModelSchema.safeParse(config);
    if (!parsed.success || !models.includes(parsed.data.settings.model)) continue;
    const { model } = parsed.data.settings;
    const key = `${model} ${projectId}`;
    counts.set(key, { model, projectId, evaluators: (counts.get(key)?.evaluators ?? 0) + 1 });
  }
  return [...counts.values()];
}
