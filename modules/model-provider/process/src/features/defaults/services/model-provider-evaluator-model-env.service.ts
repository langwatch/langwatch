import {
  computeClampedMaxTokens,
  EvaluatorConfigError,
  findLangWatchHostedModel,
  isLangWatchDecisionModelId,
  isLangWatchJudgeModelId,
  type ModelProviderApi,
  type ModelProviderEvaluatorModelEnv,
  servesIdsOutsideCatalogue,
} from "@langwatch/model-provider-contract";

import {
  getProjectModelProviders,
  type LegacyModelProviderExecution,
  prepareEnvKeys,
} from "../../../rules/legacy-model-provider.rules.ts";
import { pickMaxTokensCeiling } from "../../../rules/max-tokens-ceiling.rules.ts";

/** A refusal an evaluation files as "model not enabled" by this, never by its sentence. */
const MODEL_NOT_ENABLED = { reason: "model_not_enabled" } as const;

/** LangWatch's own models: hosted by LangWatch, never a row the project adds or turns on. */
const LANGWATCH_PROVIDER = "langwatch";

/**
 * Why an evaluator cannot run a `langwatch/*` model: Model Providers cannot add LangWatch. Only the
 * LLM-as-judge types run LangWatch Evals (they reach it before this lookup), so only they are
 * pointed to it; every other type is told to pick a model of its own providers.
 */
function langwatchModelRefusal({
  model,
  runsLangWatchEvals,
}: {
  model: string;
  runsLangWatchEvals: boolean;
}): EvaluatorConfigError {
  const meta = { reason: "langwatch_model_not_offered" };
  if (!runsLangWatchEvals || isLangWatchDecisionModelId(model)) {
    return new EvaluatorConfigError(
      "LangWatch's hosted models aren't available for this evaluator type. " +
        "Pick a model from one of your own model providers.",
      { meta },
    );
  }
  const label = findLangWatchHostedModel(model)?.label ?? "This LangWatch model";
  const name = isLangWatchJudgeModelId(model) ? `${label} judges scenarios and` : label;
  return new EvaluatorConfigError(
    `${name} isn't offered for evaluators. Pick LangWatch Evals (preview) for this evaluator, ` +
      "or a model from one of your own model providers.",
    { meta },
  );
}

const GENERATION_PARAMS = [
  "temperature",
  "max_tokens",
  "top_p",
  "frequency_penalty",
  "presence_penalty",
  "seed",
  "reasoning_effort",
] as const;

type EvaluatorModelEnvInput = Parameters<ModelProviderApi["prepareEvaluatorModelEnv"]>[0];
type EvaluatorModelInput = Parameters<ModelProviderApi["assertEvaluatorModelEnabled"]>[0];

/**
 * The environment block an evaluator calls one model with (main's `setupModelEnv`), and the
 * headers langevals is posted to with when the call goes through nlpgo's proxy (ADR-203).
 */
export class ModelProviderEvaluatorModelEnvService {
  readonly #modelProviders: Pick<
    ModelProviderApi,
    "getExecutionProviders" | "findRowServingModel" | "prepareLangevalsExecution"
  >;
  readonly #environment: Readonly<Record<string, string | undefined>>;

  private constructor(options: {
    modelProviders: Pick<
      ModelProviderApi,
      "getExecutionProviders" | "findRowServingModel" | "prepareLangevalsExecution"
    >;
    environment: Readonly<Record<string, string | undefined>>;
  }) {
    this.#modelProviders = options.modelProviders;
    this.#environment = options.environment;
  }

  static create(options: {
    modelProviders: Pick<
      ModelProviderApi,
      "getExecutionProviders" | "findRowServingModel" | "prepareLangevalsExecution"
    >;
    /** The composing process's fallback for every provider key a row did not store. */
    environment: Readonly<Record<string, string | undefined>>;
  }): ModelProviderEvaluatorModelEnvService {
    return new ModelProviderEvaluatorModelEnvService(options);
  }

  async prepare({
    projectId,
    model,
    embeddings,
    settings,
    runsLangWatchEvals,
  }: EvaluatorModelEnvInput): Promise<ModelProviderEvaluatorModelEnv> {
    const modelProvider = await this.#providerServing({
      projectId,
      model,
      embeddings,
      runsLangWatchEvals,
    });

    const prefix = embeddings ? "X_LITELLM_EMBEDDINGS_" : "X_LITELLM_";
    const call = await this.#modelProviders.prepareLangevalsExecution({ model, projectId });
    const envResult: Record<string, string> = Object.fromEntries(
      Object.entries(call.parameters).map(([key, value]) => [`${prefix}${key}`, value]),
    );

    // Generation settings belong to the judge: an embeddings call takes none, and Bedrock
    // refuses one it is sent ("extraneous key [max_tokens] is not permitted").
    if (!embeddings) {
      Object.assign(
        envResult,
        generationParamsEnv({
          prefix,
          settings,
          maxTokensCeiling: pickMaxTokensCeiling(model, modelProvider),
        }),
      );
      return { env: envResult, headers: call.headers };
    }

    return {
      env: {
        ...envResult,
        ...prepareEnvKeys({ modelProvider, environment: { ...this.#environment } }),
      },
      headers: call.headers,
    };
  }

  /** Refuses a judge model the project's providers do not serve, as `prepare` refuses it. */
  async assertEnabled(input: EvaluatorModelInput): Promise<void> {
    await this.#providerServing({ ...input, embeddings: false });
  }

  /** The model's provider, or the config error an evaluation files as "model not enabled". */
  async #providerServing({
    projectId,
    model,
    embeddings,
    runsLangWatchEvals,
  }: EvaluatorModelInput & { embeddings: boolean }): Promise<LegacyModelProviderExecution> {
    const modelProviders = await getProjectModelProviders(this.#modelProviders, projectId);
    const provider = model.split("/")[0]!;
    const modelProvider = modelProviders[provider];

    if (!modelProvider && provider === LANGWATCH_PROVIDER) {
      throw langwatchModelRefusal({ model, runsLangWatchEvals: runsLangWatchEvals === true });
    }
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
    const modelList = embeddings ? modelProvider.embeddingsModels : modelProvider.models;
    const customModelList = embeddings
      ? modelProvider.customEmbeddingsModels
      : modelProvider.customModels;
    const isCustomModel = customModelList?.some((entry) => entry.modelId === modelName);

    const listIsWhole = !servesIdsOutsideCatalogue(provider);
    if (listIsWhole && modelList?.length && !modelList.includes(modelName) && !isCustomModel) {
      const served = await this.#isServedByAnyRow({ projectId, provider, model: modelName });
      if (!served) {
        throw new EvaluatorConfigError(
          `Model ${modelName} is not in the ${
            embeddings ? "embedding models" : "models"
          } list for ${provider}, please select another model for running this evaluation`,
          { meta: MODEL_NOT_ENABLED },
        );
      }
    }

    return modelProvider;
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

/** The whitelisted generation settings, with `max_tokens` clamped to the model's ceiling. */
function generationParamsEnv({
  prefix,
  settings,
  maxTokensCeiling,
}: {
  prefix: string;
  settings: Readonly<Record<string, unknown>> | undefined;
  maxTokensCeiling: number | undefined;
}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const param of GENERATION_PARAMS) {
    const value = settings?.[param];
    if (value === undefined || value === null) continue;
    if (param === "max_tokens" && typeof value === "number") {
      env[`${prefix}${param}`] = String(computeClampedMaxTokens(value, maxTokensCeiling));
    } else if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      env[`${prefix}${param}`] = String(value);
    } else {
      env[`${prefix}${param}`] = JSON.stringify(value);
    }
  }
  return env;
}
