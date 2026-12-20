/** Models their provider no longer serves: a call answers 404, so no default may name one. */
export const RETIRED_MODEL_IDS: readonly string[] = ["openai/gpt-5-mini", "openai/gpt-5-nano"];

/** Whether a model id, with or without its provider prefix, names a retired model. */
export function isRetiredModel(model: string): boolean {
  return RETIRED_MODEL_IDS.some((id) => id === model || id.split("/")[1] === model);
}
