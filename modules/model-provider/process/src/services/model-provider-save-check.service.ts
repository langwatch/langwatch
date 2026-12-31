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

/** A named model with a shutdown date behind it or within 30 days. */
type DueModel = Readonly<{ modelId: string; isShutDown: boolean; date: string }>;

function dueModelsOf({ models, savedModels }: Omit<ModelsToSave, "projectId">): DueModel[] {
  return [...new Set(models)].flatMap<DueModel>((modelId) => {
    if (savedModels.includes(modelId)) return [];
    const shutdown = modelShutdownOf({ modelId });
    if (shutdown.isShutDown) return [{ modelId, isShutDown: true, date: shutdown.date }];
    const upcoming = upcomingModelShutdownOf({ modelId });
    return upcoming.isUpcoming ? [{ modelId, isShutDown: false, date: upcoming.date }] : [];
  });
}

/** What both answers say of the model: the sentence the product shows, and what to use instead. */
function factsOf({ modelId, date }: DueModel): Omit<ModelSaveWarning, "code"> {
  const notice = savedModelNoticeOf({ modelId });
  const sentence = notice.isDue ? notice.sentence : "";
  const [replacement] = findModelReplacements(modelId);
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
    const providers = Object.values(rows).map((row) =>
      toSelectableProvider({ ...row, servedModels: null }),
    );
    return named.filter(
      ({ modelId }) =>
        !isCustomModelOf({ modelId, providers }) &&
        !isAtOwnAddress({ model: modelId, providers: enabled }),
    );
  }
}
