/**
 * The chat models a project can fall back to on its own keys.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import { pickChatModel } from "./catalog/latest-aliases.ts";
import { isChatSurfaceCatalogModel, isPickableCatalogModel } from "./catalog/model-catalog.ts";
import { isShutDownModel } from "./catalog/model-shutdowns.ts";
import { pickNewestFastChatModel } from "./catalog/model-tiers.ts";
import { bareModelIdOf, providerModelIdOf } from "./catalog/provider-catalogue-vendors.ts";
import { suggestTierTargets } from "./catalog/tier-targets.ts";
import { isSecretCredentialField } from "./model-provider-credential.ts";
import { findModelProviderDefinition, modelProviders } from "./model-provider-registry.ts";
import type { ModelProviderExecution } from "./model-provider.ts";

type ProviderRow = Pick<
  ModelProviderExecution,
  "enabled" | "isSystem" | "customKeys" | "customModels"
>;

const isSet = (value: unknown) => typeof value === "string" && value.trim() !== "";

/**
 * Whether a stored row is on and holds the project's own way in: a key, or an address of its own.
 * A row managed by LangWatch, or one that only names a region, would call with another's key.
 */
function isOwnChatProvider({ provider, row }: { provider: string; row: ProviderRow }): boolean {
  const definition = findModelProviderDefinition(provider);
  if (!row.enabled || row.isSystem || !row.customKeys || "MANAGED" in row.customKeys) return false;
  if (definition?.type !== "llm" || definition.restrictedToFeatureKeys) return false;
  if (!definition.keysSchema.validate(row.customKeys)) return false;
  return Object.entries(row.customKeys).some(
    ([key, value]) => isSet(value) && (isSecretCredentialField(key) || isAddress(key)),
  );
}

const isAddress = (key: string) => key.endsWith("_BASE_URL") || key.endsWith("_ENDPOINT");

/** The provider's small model in the catalogue: its pinned one, else the cheapest it lists. */
function findCatalogueModels(provider: string): string[] {
  const pinned = pickChatModel(provider, "fast");
  if (pinned) return [providerModelIdOf(pinned)];
  return suggestTierTargets({ tier: "fast", boundProviderTypes: [provider], limit: 50 })
    .map(({ modelId }) => modelId)
    .filter((modelId) => isPickableCatalogModel(modelId) && isChatSurfaceCatalogModel(modelId))
    .slice(0, 1);
}

/** The small one of the models the row lists itself, as an Azure or a Bedrock row does. */
function findListedModels({ provider, row }: { provider: string; row: ProviderRow }): string[] {
  const listed = (row.customModels ?? [])
    .filter(({ type }) => type === "chat")
    .map(({ id }) => `${provider}/${id}`);
  const pick = pickNewestFastChatModel({ models: listed });
  return pick ? [pick] : [];
}

/**
 * A small chat model of each provider the project switched on with its own key, best first. The
 * order is the registry's, never the rows', so one project always gets the same model; providers
 * with a catalogue model come before those that only have listed ones.
 */
export function ownChatModelsOf(providers: Readonly<Record<string, ProviderRow>>): string[] {
  const own = Object.keys(modelProviders).flatMap((provider) => {
    const row = providers[provider];
    if (!row || !isOwnChatProvider({ provider, row })) return [];
    const listed = findListedModels({ provider, row });
    // An address of the project's own may serve nothing but the models listed for it.
    const servesListedOnly =
      listed.length > 0 &&
      Object.keys(row.customKeys ?? {}).some(
        (key) => isAddress(key) && isSet(row.customKeys?.[key]),
      );
    return [{ catalogue: servesListedOnly ? [] : findCatalogueModels(provider), listed }];
  });
  return [...own.flatMap(({ catalogue }) => catalogue), ...own.flatMap(({ listed }) => listed)];
}

/**
 * Whether a model's provider shut it down and the project lists no model of its own under that
 * name, as one behind its own address is.
 */
export function isShutDownFor({
  model,
  providers,
}: {
  model: string;
  providers: Readonly<Record<string, Pick<ModelProviderExecution, "customModels">>>;
}): boolean {
  const listed = providers[model.split("/")[0] ?? ""]?.customModels ?? [];
  return isShutDownModel(model) && !listed.some(({ id }) => id === bareModelIdOf(model));
}
