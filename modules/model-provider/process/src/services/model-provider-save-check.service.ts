/**
 * What a save through the API, the CLI, the MCP server or an SDK is told about a model its
 * provider shuts down.
 * @see modules/model-provider/specs/model-save-check.feature
 */
import {
  findModelReplacements,
  isAtOwnAddress,
  isCustomModelOf,
  modelShutdownOf,
  providerModelIdOf,
  translateModelIdForLitellm,
  type ModelProviderApi,
  type ModelSaveWarning,
  ModelShutDownError,
  type ModelsToSave,
  toSelectableProvider,
  savedModelNoticeOf,
  upcomingModelShutdownOf,
} from "@langwatch/model-provider-contract";

type ModelProviderSaveCheckDeps = Readonly<{
  modelProviders: Pick<ModelProviderApi, "getExecutionProviders">;
}>;

/** A named model with a shutdown date behind it or within 30 days, and its id in the catalogue. */
type DueModel = Readonly<{
  modelId: string;
  catalogueId: string;
  isShutDown: boolean;
  date: string;
}>;

/** The one spelling of an id a save may write as `mistralai/…`, with `:batch` or with dots. */
const catalogueIdOf = (modelId: string): string =>
  translateModelIdForLitellm(providerModelIdOf(modelId.replace(/:batch$/, "")));

function dueModelsOf({ models, savedModels }: Omit<ModelsToSave, "projectId">): DueModel[] {
  const saved = new Set(savedModels.map(catalogueIdOf));
  return [...new Set(models)].flatMap<DueModel>((modelId) => {
    const catalogueId = catalogueIdOf(modelId);
    if (saved.has(catalogueId)) return [];
    const named = { modelId, catalogueId };
    const shutdown = modelShutdownOf({ modelId: catalogueId });
    if (shutdown.isShutDown) return [{ ...named, isShutDown: true, date: shutdown.date }];
    const upcoming = upcomingModelShutdownOf({ modelId: catalogueId });
    return upcoming.isUpcoming ? [{ ...named, isShutDown: false, date: upcoming.date }] : [];
  });
}

/** What both answers say of the model: the sentence the product shows, and what to use instead. */
function factsOf({ modelId, catalogueId, date }: DueModel): Omit<ModelSaveWarning, "code"> {
  const notice = savedModelNoticeOf({ modelId: catalogueId });
  const sentence = notice.isDue ? notice.sentence : "";
  const [replacement] = findModelReplacements(catalogueId);
  const facts = { model: modelId, shutDownOn: date };
  if (replacement === undefined) return { ...facts, message: sentence };
  const message = `${sentence.replace(/\.$/, "")}, for example ${replacement}.`;
  return { ...facts, message, replacement };
}

export class ModelProviderSaveCheckService {
  static create(deps: ModelProviderSaveCheckDeps): ModelProviderSaveCheckService {
    return new ModelProviderSaveCheckService(deps);
  }

  private constructor(private readonly deps: ModelProviderSaveCheckDeps) {}

  /** Refuses a new model that was shut down; answers a warning for each that soon will be. */
  async check({ projectId, models, savedModels }: ModelsToSave): Promise<ModelSaveWarning[]> {
    const named = dueModelsOf({ models, savedModels });
    if (named.length === 0) return [];
    const due = await this.atVendor({ projectId, named });
    const stopped = due.find(({ isShutDown }) => isShutDown);
    if (stopped) throw new ModelShutDownError(factsOf(stopped));
    return due.map((model) => ({ code: "model_shutting_down", ...factsOf(model) }));
  }

  /** The models the project calls at their provider's own API, which the dates hold for. */
  private async atVendor({
    projectId,
    named,
  }: {
    projectId: string;
    named: DueModel[];
  }): Promise<DueModel[]> {
    const rows = await this.deps.modelProviders.getExecutionProviders({ projectId });
    const enabled = Object.fromEntries(Object.entries(rows).filter(([, row]) => row.enabled));
    // The address goes along: a provider's own one adds its models as custom ones.
    const providers = Object.values(rows).map((row) => ({
      ...toSelectableProvider({ ...row, servedModels: null }),
      customKeys: row.customKeys,
    }));
    return named.filter(
      ({ modelId }) =>
        !isCustomModelOf({ modelId, providers }) &&
        !isAtOwnAddress({ model: modelId, providers: enabled }),
    );
  }
}
