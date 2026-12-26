import { getModelsForProvider, isPickableCatalogModel } from "./model-catalog.ts";

export type ProviderOnboardingDefaultPlan = {
  DEFAULT?: string;
  FAST?: string;
  EMBEDDINGS?: string;
};

function findLatestEmbedding(provider: string): string | undefined {
  const embeddings = getModelsForProvider(provider)
    .filter((model) => model.mode === "embedding" && isPickableCatalogModel(model.id))
    .map((model) => model.id);
  // A seed id keeps the provider's own prefix spelling: Voyage's catalogue models also sit
  // under `voyageai`, and seeding `voyageai/voyage-code-4` would change the default model.
  const own = embeddings.filter((id) => id.startsWith(`${provider}/`));
  const pool = own.length > 0 ? own : embeddings;

  return pool.toSorted((left, right) => embeddingVersion(right) - embeddingVersion(left))[0];
}

function embeddingVersion(model: string): number {
  const suffix = model.split("/")[1] ?? "";
  return Number(/\d+/.exec(suffix)?.[0] ?? 0);
}

export function buildProviderOnboardingDefaultPlan(
  provider: string,
): ProviderOnboardingDefaultPlan {
  if (provider === "openai") {
    return {
      DEFAULT: "openai/latest",
      FAST: "openai/latest-mini",
      EMBEDDINGS: findLatestEmbedding("openai"),
    };
  }
  if (provider === "anthropic") {
    return { DEFAULT: "anthropic/latest", FAST: "anthropic/latest-mini" };
  }
  if (provider === "gemini") {
    return {
      DEFAULT: "gemini/latest",
      FAST: "gemini/latest-mini",
      EMBEDDINGS: findLatestEmbedding("gemini"),
    };
  }
  if (provider === "voyage") {
    return { EMBEDDINGS: findLatestEmbedding("voyage") };
  }

  return {};
}
