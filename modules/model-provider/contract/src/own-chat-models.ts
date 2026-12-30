/**
 * The chat models a project can fall back to on its own keys.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import { pickChatModel } from "./catalog/latest-aliases.ts";
import {
  findModelById,
  getModelsForProvider,
  isChatSurfaceCatalogModel,
  isPickableCatalogModel,
  pickModelMetadata,
  servedModelIdOf,
} from "./catalog/model-catalog.ts";
import {
  isShutDownModel,
  modelShutdownOf,
  upcomingModelShutdownOf,
} from "./catalog/model-shutdowns.ts";
import { isSameGeneration, pickNewestFastChatModel } from "./catalog/model-tiers.ts";
import { bareModelIdOf, providerModelIdOf } from "./catalog/provider-catalogue-vendors.ts";
import { getStaticModelCostRates } from "./catalog/static-model-costs.ts";
import { blendedPriceOf, isRankableByPrice } from "./catalog/tier-targets.ts";
import { findMatchingModelCost } from "./model-cost.ts";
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

/** The catalogue entry of a listed model, on a host the catalogue does not know as well. */
function catalogueIdOf(model: string): string {
  const served = servedModelIdOf(model);
  if (findModelById(served).length > 0) return served;
  return findMatchingModelCost(model, getStaticModelCostRates())[0]?.model ?? served;
}

/** Whether the vendor shut the model down, or does within the notice window. */
function isEnding(model: string): boolean {
  const modelId = catalogueIdOf(model);
  return modelShutdownOf({ modelId }).isShutDown || upcomingModelShutdownOf({ modelId }).isUpcoming;
}

/** The cheapest model the catalogue prices and that takes the tool a judge answers with, if any. */
function findCheapestJudgeModel(models: readonly string[]): string[] {
  return models
    .flatMap((model) => {
      const metadata = pickModelMetadata(catalogueIdOf(model));
      if (!metadata || !isRankableByPrice(metadata)) return [];
      const takesTool = ["tools", "tool_choice"].every((parameter) =>
        metadata.supportedParameters.includes(parameter),
      );
      return takesTool ? [{ model, price: blendedPriceOf(metadata) }] : [];
    })
    .toSorted((a, b) => a.price - b.price)
    .slice(0, 1)
    .map(({ model }) => model);
}

/**
 * The provider's cheapest current judge in the catalogue. Current is the generation of its pinned
 * fast model: older and open-weight entries are cheaper, but its API may not serve them.
 */
function findCatalogueModels(provider: string): string[] {
  const pinned = pickChatModel(provider, "fast");
  const current = getModelsForProvider(provider)
    .filter(({ mode }) => mode === "chat")
    .map(({ id }) => id)
    .filter((id) => isPickableCatalogModel(id) && isChatSurfaceCatalogModel(id) && !isEnding(id))
    .filter((id) => !pinned || (id !== pinned && isSameGeneration(id, pinned)));
  // The pinned model is first, so it wins from another of the same price.
  const pins = pinned && !isEnding(pinned) ? [pinned] : [];
  return findCheapestJudgeModel([...pins, ...current]).map(providerModelIdOf);
}

/**
 * The cheapest judge among the models the row lists itself, as an Azure or a Bedrock row does. One
 * its vendor is ending counts only where nothing else is listed: a host keeps its own dates.
 */
function findListedModels({ provider, row }: { provider: string; row: ProviderRow }): string[] {
  const listed = (row.customModels ?? [])
    .filter(({ type }) => type === "chat")
    .map(({ id }) => `${provider}/${id}`);
  const lasting = listed.filter((model) => !isEnding(model));
  const models = lasting.length > 0 ? lasting : listed;
  const cheapest = findCheapestJudgeModel(models);
  if (cheapest.length > 0) return cheapest;
  const pick = pickNewestFastChatModel({ models });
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
