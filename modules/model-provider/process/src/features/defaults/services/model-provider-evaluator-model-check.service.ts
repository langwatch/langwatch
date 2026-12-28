import {
  EvaluatorConfigError,
  type ModelProviderApi,
  servesIdsOutsideCatalogue,
} from "@langwatch/model-provider-contract";

import { getProjectModelProviders } from "../../../rules/legacy-model-provider.rules.ts";

/** A refusal an evaluation files as "model not enabled" by this, never by its sentence. */
const MODEL_NOT_ENABLED = { reason: "model_not_enabled" } as const;

type EvaluatorModelReads = Pick<ModelProviderApi, "getExecutionProviders" | "findRowServingModel">;

/** Whether a project's providers serve a judge model, before anything is asked of it. */
export class ModelProviderEvaluatorModelCheckService {
  readonly #modelProviders: EvaluatorModelReads;

  private constructor({ modelProviders }: { modelProviders: EvaluatorModelReads }) {
    this.#modelProviders = modelProviders;
  }

  static create(options: {
    modelProviders: EvaluatorModelReads;
  }): ModelProviderEvaluatorModelCheckService {
    return new ModelProviderEvaluatorModelCheckService(options);
  }

  /** Throws the config error an evaluation files as "model not enabled" when none serves it. */
  async assertEnabled({
    projectId,
    model,
  }: Parameters<ModelProviderApi["assertEvaluatorModelEnabled"]>[0]): Promise<void> {
    const modelProviders = await getProjectModelProviders(this.#modelProviders, projectId);
    const provider = model.split("/")[0]!;
    const modelProvider = modelProviders[provider];

    if (!modelProvider) {
      throw new EvaluatorConfigError(`Provider ${provider} is not configured`, {
        meta: MODEL_NOT_ENABLED,
      });
    }
    if (!modelProvider.enabled) {
      throw new EvaluatorConfigError(`Provider ${provider} is not enabled`, {
        meta: MODEL_NOT_ENABLED,
      });
    }

    const modelName = model.split("/").slice(1).join("/");
    const { models, customModels } = modelProvider;
    const isCustomModel = customModels?.some((entry) => entry.modelId === modelName);
    if (servesIdsOutsideCatalogue(provider) || !models?.length) return;
    if (models.includes(modelName) || isCustomModel) return;
    if (await this.#isServedByAnyRow({ projectId, provider, model: modelName })) return;
    throw new EvaluatorConfigError(
      `Model ${modelName} is not in the models list for ${provider}, please select another model for running this evaluation`,
      { meta: MODEL_NOT_ENABLED },
    );
  }

  /** Only a row serving the model clears the list check; a failed lookup is the config error. */
  async #isServedByAnyRow(input: {
    projectId: string;
    provider: string;
    model: string;
  }): Promise<boolean> {
    try {
      return (await this.#modelProviders.findRowServingModel(input)) !== null;
    } catch {
      return false;
    }
  }
}
