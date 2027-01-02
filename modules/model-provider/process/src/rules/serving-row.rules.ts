import type { ModelProviderExecution } from "@langwatch/model-provider-contract";

/** Whether a provider row lists a model, built in or custom, so a run stays on that row. */
export function listsModel({
  row,
  model,
}: {
  row: ModelProviderExecution;
  model: string;
}): boolean {
  return (
    row.models?.includes(model) === true ||
    row.embeddingsModels?.includes(model) === true ||
    row.customModels.some(({ id }) => id === model) ||
    row.customEmbeddingsModels.some(({ id }) => id === model)
  );
}
