import { getModelsForProvider, isPickableCatalogModel } from "./model-catalog.ts";
import { bareModelIdOf } from "./provider-catalogue-vendors.ts";

export type ProviderOnboardingDefaultPlan = {
  DEFAULT?: string;
  FAST?: string;
  EMBEDDINGS?: string;
};

function findLatestEmbedding(provider: string): string | undefined {
  const embeddings = getModelsForProvider(provider)
    .filter((model) => model.mode === "embedding" && isPickableCatalogModel(model.id))
    .map((model) => `${provider}/${bareModelIdOf(model.id)}`)
    .toSorted(
      (left, right) =>
        embeddingVersion(right) - embeddingVersion(left) || left.length - right.length,
    );

  return embeddings[0];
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
