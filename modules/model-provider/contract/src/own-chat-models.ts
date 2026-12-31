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
  type ModelMetadata,
  pickModelMetadata,
  servedModelIdOf,
} from "./catalog/model-catalog.ts";
import {
  isShutDownModel,
  modelShutdownOf,
  type UpcomingModelShutdown,
  upcomingModelShutdownOf,
} from "./catalog/model-shutdowns.ts";
import { isSameGeneration, pickNewestFastChatModel } from "./catalog/model-tiers.ts";
import { providerModelIdOf } from "./catalog/provider-catalogue-vendors.ts";
import { getStaticModelCostRates } from "./catalog/static-model-costs.ts";
import { blendedPriceOf, isRankableByPrice } from "./catalog/tier-targets.ts";
import { findMatchingModelCost } from "./model-cost.ts";
import { findModelProviderDefinition, modelProviders } from "./model-provider-registry.ts";
import type { ModelProviderExecution } from "./model-provider.ts";

type ProviderRow = Pick<
  ModelProviderExecution,
  "enabled" | "isSystem" | "customKeys" | "customModels" | "serverAddress"
>;

const isSet = (value: unknown) => typeof value === "string" && value.trim() !== "";

/**
 * Whether a stored row is on and calls with the project's own key. One saved without a key can be
 * lent the server's, whatever address it names; only a saved Azure gateway never is.
 */
function isOwnChatProvider({ provider, row }: { provider: string; row: ProviderRow }): boolean {
  const definition = findModelProviderDefinition(provider);
  if (!row.enabled || row.isSystem || !row.customKeys || "MANAGED" in row.customKeys) return false;
  if (definition?.type !== "llm" || definition.restrictedToFeatureKeys) return false;
  if (!definition.keysSchema.validate(row.customKeys)) return false;
  const ownFields = [definition.apiKey, "AZURE_API_GATEWAY_BASE_URL"];
  return ownFields.some((field) => isSet(row.customKeys?.[field]));
}

/** The hosts of the vendors whose address a row can change; a regional one is below its host. */
const VENDOR_HOSTS = ["api.openai.com", "api.anthropic.com", "mistral.ai"];

/** Whether an address is a vendor's own, as https://eu.api.openai.com/v1 is OpenAI's. */
function isVendorAddress(address: string): boolean {
  const [, named = ""] =
    /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^/?#@]*@)?([^/?#:]*)/i.exec(address) ?? [];
  const host = named.toLowerCase();
  return VENDOR_HOSTS.some((vendor) => host === vendor || host.endsWith(`.${vendor}`));
}

type AddressedRow = Pick<ModelProviderExecution, "customKeys" | "serverAddress">;

/**
 * Whether the row's calls go to an address that is not the vendor's, which decides what it serves:
 * the one saved on it, else the one in the server's settings.
 */
function hasOwnAddress(row: AddressedRow | undefined): boolean {
  const saved = Object.entries(row?.customKeys ?? {}).flatMap(([key, value]) =>
    typeof value === "string" && isSet(value) && /_(BASE_URL|ENDPOINT)$/.test(key)
      ? [value.trim()]
      : [],
  );
  const addresses = saved.length > 0 ? saved : [row?.serverAddress ?? ""].filter(isSet);
  return addresses.some((address) => !isVendorAddress(address));
}

/** The catalogue entry of a listed model, on a host the catalogue does not know as well. */
function catalogueIdOf(model: string): string {
  const served = servedModelIdOf(model);
  if (findModelById(served).length > 0) return served;
  return findMatchingModelCost(model, getStaticModelCostRates())[0]?.model ?? served;
}

/** Whether the model's own vendor shut it down there, or does within the notice window. */
const isEnding = (modelId: string) =>
  modelShutdownOf({ modelId }).isShutDown || upcomingModelShutdownOf({ modelId }).isUpcoming;

/** Whether a model takes the tool a judge answers with, as far as the catalogue knows it. */
function takesJudgeTool({ supportedParameters }: Pick<ModelMetadata, "supportedParameters">) {
  return ["tools", "tool_choice"].every((parameter) => supportedParameters.includes(parameter));
}

/** The cheapest model the catalogue prices and that takes the tool a judge answers with, if any. */
function findCheapestJudgeModel(models: readonly string[]): string[] {
  return models
    .flatMap((model) => {
      const metadata = pickModelMetadata(catalogueIdOf(model));
      if (!metadata || !isRankableByPrice(metadata)) return [];
      return takesJudgeTool(metadata) ? [{ model, price: blendedPriceOf(metadata) }] : [];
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

/** Whether a listed model can answer a judge: one the catalogue does not know may. */
function mayJudge(model: string): boolean {
  const metadata = pickModelMetadata(catalogueIdOf(model));
  return !metadata || takesJudgeTool(metadata);
}

/**
 * The cheapest judge among the models the row lists itself, as an Azure or a Bedrock row does. One
 * that is ending counts only where nothing else can judge.
 */
function findListedModels({ provider, row }: { provider: string; row: ProviderRow }): string[] {
  const listed = (row.customModels ?? [])
    .filter(({ type }) => type === "chat")
    .map(({ id }) => `${provider}/${id}`)
    .filter(mayJudge);
  const providers = { [provider]: row };
  const lasting = listed.filter((model) => !isEndingFor({ model, providers }));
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
      hasOwnAddress(row) && (row.customModels ?? []).some(({ type }) => type === "chat");
    return [{ catalogue: servesListedOnly ? [] : findCatalogueModels(provider), listed }];
  });
  return [...own.flatMap(({ catalogue }) => catalogue), ...own.flatMap(({ listed }) => listed)];
}

/** A named model, and the rows of the project that may serve it. */
type NamedModel = Readonly<{
  model: string;
  providers: Readonly<Record<string, AddressedRow>>;
}>;

/** Whether a model runs behind an address of the project's own, which keeps its own dates. */
export const isAtOwnAddress = ({ model, providers }: NamedModel): boolean =>
  hasOwnAddress(providers[model.split("/")[0] ?? ""]);

/**
 * Whether a model's vendor shut it down for the project. The dates are the vendor's own: the same
 * model on Azure, Bedrock, Vertex AI or an address of the project's own keeps its own.
 */
export function isShutDownFor(named: NamedModel): boolean {
  return isShutDownModel(named.model) && !isAtOwnAddress(named);
}

/** Whether a model is shut down for the project, or is within the notice window. */
export function isEndingFor(named: NamedModel): boolean {
  return isEnding(named.model) && !isAtOwnAddress(named);
}

/** The day a model that still answers for the project ends, where that is within the window. */
export function upcomingShutdownFor(named: NamedModel): UpcomingModelShutdown {
  if (isAtOwnAddress(named)) return { isUpcoming: false };
  return upcomingModelShutdownOf({ modelId: named.model });
}
