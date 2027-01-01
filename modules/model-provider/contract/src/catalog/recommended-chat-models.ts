import { pickRecommendedChatModel } from "./latest-aliases.ts";
import { getPickableProviderModelOptions } from "./model-catalog.ts";
import { bareModelIdOf } from "./provider-catalogue-vendors.ts";

/**
 * A provider's catalog chat models, its recommendation first.
 * Spec: specs/features/onboarding/guided-welcome-takeover.feature
 */
export function findRecommendedChatModels({
  provider,
  limit,
}: {
  provider: string;
  limit: number;
}): string[] {
  const catalog = getPickableProviderModelOptions(provider, "chat").map((option) => option.value);
  const pick = pickRecommendedChatModel(provider);
  const recommended = pick === null ? undefined : bareModelIdOf(pick);
  const ordered = recommended
    ? [recommended, ...catalog.filter((model) => model !== recommended)]
    : catalog;
  return ordered.slice(0, limit);
}
