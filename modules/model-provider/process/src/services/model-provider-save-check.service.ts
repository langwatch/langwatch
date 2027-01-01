/**
 * What a save through the API, the CLI, the MCP server or an SDK is told about a model its
 * provider shuts down.
 * @see modules/model-provider/specs/model-save-check.feature
 */
import {
  findModelReplacements,
  isAtOwnAddress,
  isCustomModelOf,
  type ModelProvider,
  type ModelProviderExecution,
  modelIdsThatLeftTheCatalogue,
  modelIdsWithShutdownDate,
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

import { listsModel } from "../rules/serving-row.rules.ts";

type ModelProviderSaveCheckDeps = Readonly<{
  modelProviders: Pick<ModelProviderApi, "getExecutionProviders" | "findRowServingModel">;
}>;

/** A named model with a shutdown date behind it or within 30 days, and its id in the catalogue. */
type DueModel = Readonly<{
  modelId: string;
  catalogueId: string;
  isShutDown: boolean;
  date: string;
}>;

/** The id without the batch lane, which runs the same model on the same provider row. */
const standardIdOf = (modelId: string): string => modelId.replace(/:batch$/, "");

/**
 * The one spelling of an id a save may write as `mistralai/…`, with `:batch`, with dots or, at
 * Anthropic, with the day of its release.
 */
const sameIdOf = (modelId: string): string =>
  translateModelIdForLitellm(providerModelIdOf(standardIdOf(modelId))).replace(
    /^(anthropic\/.+)-20\d{6}$/,
    "$1",
  );

/** The id the shutdown dates are kept under, by the one spelling of it. */
const DATED_ID_BY_SAME_ID: ReadonlyMap<string, string> = new Map(
  [...modelIdsThatLeftTheCatalogue, ...modelIdsWithShutdownDate].map((id) => [sameIdOf(id), id]),
);

const catalogueIdOf = (modelId: string): string => {
  const same = sameIdOf(modelId);
  return DATED_ID_BY_SAME_ID.get(same) ?? same;
};

type ProviderRow = ModelProvider | ModelProviderExecution;
type ProviderRows = Readonly<Record<string, ModelProviderExecution>>;

/** Whether the row that serves a model keeps it past the vendor's day. */
function keepsModel({ modelId, row }: { modelId: string; row: ProviderRow }): boolean {
  if (row.enabled && isAtOwnAddress({ model: modelId, providers: { [row.provider]: row } })) {
    return true;
  }
  // The address goes along: a provider's own one adds its models as custom ones.
  const provider = {
    ...toSelectableProvider({ ...row, servedModels: null }),
    customKeys: row.customKeys,
  };
  return isCustomModelOf({ modelId, providers: [provider] });
}

function dueModelsOf({
  models,
  savedModels,
}: Pick<ModelsToSave, "models" | "savedModels">): DueModel[] {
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

  /**
   * Refuses a new model that was shut down, unless the save asks for a warning; answers a warning
   * for each that soon will be.
   */
  async check({
    projectId,
    models,
    savedModels,
    whenShutDown = "refuse",
  }: ModelsToSave): Promise<ModelSaveWarning[]> {
    const named = dueModelsOf({ models, savedModels });
    if (named.length === 0) return [];
    const due = await this.atVendor({ projectId, named });
    const stopped = due.find(({ isShutDown }) => isShutDown);
    if (stopped && whenShutDown === "refuse") throw new ModelShutDownError(factsOf(stopped));
    return due.map((model) => ({
      code: model.isShutDown ? "model_shut_down" : "model_shutting_down",
      ...factsOf(model),
    }));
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
    const checked = await Promise.all(
      named.map(async (model) => ({
        model,
        isKept: await this.isKept({ projectId, rows, model }),
      })),
    );
    return checked.filter(({ isKept }) => !isKept).map(({ model }) => model);
  }

  /** Whether the project serves the model itself, under any spelling of its id. */
  private async isKept({
    projectId,
    rows,
    model,
  }: {
    projectId: string;
    rows: ProviderRows;
    model: DueModel;
  }): Promise<boolean> {
    const { modelId: written, catalogueId } = model;
    const spellings = [written, standardIdOf(written), sameIdOf(written), catalogueId];
    const kept = await Promise.all(
      [...new Set(spellings)].map(async (modelId) => {
        const row = await this.findServingRow({ projectId, rows, modelId });
        return row !== undefined && keepsModel({ modelId, row });
      }),
    );
    return kept.includes(true);
  }

  /** The row a run calls: the selected one, unless only another row of the provider lists it. */
  private async findServingRow({
    projectId,
    rows,
    modelId,
  }: {
    projectId: string;
    rows: ProviderRows;
    modelId: string;
  }): Promise<ProviderRow | undefined> {
    const [provider = "", ...rest] = modelId.split("/");
    const model = rest.join("/");
    const selected = rows[provider];
    if (!selected) return undefined;
    if (listsModel({ row: selected, model })) return selected;
    const other = await this.deps.modelProviders.findRowServingModel({
      projectId,
      provider,
      model,
    });
    return other ?? selected;
  }
}
