import { providerModelIdOf, vendorCatalogueIdsOf } from "./provider-catalogue-vendors.ts";

/**
 * What to use instead of a chat model its provider shuts down: the family the provider's own
 * deprecations page names, at its current version. Pages as in `model-shutdowns.ts`.
 */
const MODELS_BY_REPLACEMENT: Readonly<Record<string, readonly string[]>> = {
  "openai/gpt-6.2-sol": [
    "openai/chatgpt-4o-latest",
    "openai/gpt-4",
    "openai/gpt-4-0314",
    "openai/gpt-4-1106-preview",
    "openai/gpt-4-turbo",
    "openai/gpt-4-turbo-preview",
    "openai/gpt-5",
    "openai/gpt-5-chat",
    "openai/gpt-5-codex",
    "openai/gpt-5-pro",
    "openai/gpt-5.1",
    "openai/gpt-5.1-chat",
    "openai/gpt-5.1-codex",
    "openai/gpt-5.1-codex-max",
    "openai/gpt-5.2-chat",
    "openai/gpt-5.2-codex",
    "openai/gpt-5.3-chat",
    "openai/gpt-5.3-codex",
    "openai/o1",
    "openai/o1-pro",
    "openai/o3",
    "openai/o3-deep-research",
    "openai/o3-mini",
    "openai/o3-mini-high",
    "openai/o3-pro",
  ],
  "openai/gpt-6.1-terra": [
    "openai/codex-mini",
    "openai/gpt-3.5-turbo",
    "openai/gpt-3.5-turbo-0613",
    "openai/gpt-3.5-turbo-16k",
    "openai/gpt-3.5-turbo-instruct",
    "openai/gpt-5-mini",
    "openai/gpt-5.1-codex-mini",
    "openai/o4-mini",
    "openai/o4-mini-deep-research",
    "openai/o4-mini-high",
  ],
  "openai/gpt-6-luna": [
    "openai/gpt-4.1",
    "openai/gpt-4.1-mini",
    "openai/gpt-4.1-nano",
    "openai/gpt-4o",
    "openai/gpt-4o-2024-05-13",
    "openai/gpt-4o-2024-08-06",
    "openai/gpt-4o-2024-11-20",
    "openai/gpt-4o-mini",
    "openai/gpt-4o-mini-2024-07-18",
    "openai/gpt-4o-mini-search-preview",
    "openai/gpt-4o-search-preview",
    "openai/gpt-5-nano",
    "openai/gpt-5.4-nano",
  ],
  "anthropic/claude-opus-5-6": [
    "anthropic/claude-opus-4",
    "anthropic/claude-opus-4-1",
    "anthropic/claude-opus-4.1",
    "anthropic/claude-opus-4-5",
    "anthropic/claude-opus-4.5",
  ],
  "anthropic/claude-sonnet-5-6": [
    "anthropic/claude-3.5-sonnet",
    "anthropic/claude-3.7-sonnet",
    "anthropic/claude-sonnet-4",
    "anthropic/claude-sonnet-4-5",
    "anthropic/claude-sonnet-4.5",
  ],
  "anthropic/claude-haiku-5-5": [
    "anthropic/claude-3-haiku",
    "anthropic/claude-3-5-haiku",
    "anthropic/claude-3.5-haiku",
  ],
  "gemini/gemini-3.8-flash": [
    "gemini/gemini-2.0-flash-001",
    "gemini/gemini-2.5-flash-preview-09-2025",
    "gemini/gemini-2.5-pro-preview",
    "gemini/gemini-2.5-pro-preview-05-06",
  ],
  "gemini/gemini-3.5-flash-lite": [
    "gemini/gemini-2.0-flash-lite-001",
    "gemini/gemini-2.5-flash-lite-preview-09-2025",
    "gemini/gemini-3.1-flash-lite-preview",
  ],
  "mistralai/mistral-large-4-0": [
    "mistralai/mistral-large-2407",
    "mistralai/mistral-large-2411",
    "mistralai/mistral-large-2512",
    "mistralai/mistral-medium-3-5",
    "mistralai/pixtral-large-2411",
  ],
  "doubleword/deepseek-ai/DeepSeek-V4.1-Flash-1017": [
    "doubleword/deepseek-ai/DeepSeek-V4-Pro-0813",
    "doubleword/deepseek-ai/DeepSeek-V4.1-Flash",
  ],
  "doubleword/google/gemma-4-31B-it": ["doubleword/meta-models/Muse-Glimmer-30B"],
  "doubleword/Qwen/Qwen3.8-27B-FP8": ["doubleword/meta/muse-spark-open"],
  "doubleword/moonshotai/Kimi-K3.1-Pro": ["doubleword/moonshotai/kimi-k3"],
};

const REPLACEMENT_BY_MODEL: ReadonlyMap<string, string> = new Map(
  Object.entries(MODELS_BY_REPLACEMENT).flatMap(([replacement, models]) =>
    models.map((model) => [model, providerModelIdOf(replacement)] as const),
  ),
);

/** The model to use instead of one its provider shuts down, or none where no one model fits. */
export function findModelReplacements(modelId: string): string[] {
  const id = modelId.replace(/:batch$/, "");
  const found = [id, ...vendorCatalogueIdsOf(id)].flatMap(
    (candidate) => REPLACEMENT_BY_MODEL.get(candidate) ?? [],
  );
  return found.slice(0, 1);
}
