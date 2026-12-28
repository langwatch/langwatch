import { HandledError } from "@langwatch/handled-error";
import {
  expandLatestAlias,
  isCodexModel,
  ModelExecutionUnavailableError,
  type ModelCostRate,
  ModelProviderDisabledError,
  type ModelProviderApi,
  ModelProviderUnavailableError,
  type PrivateEndpointsHeaders,
  type SpendOnlineEvaluation,
} from "@langwatch/model-provider-contract";
import type { EmbeddingModel, LanguageModel } from "ai";

import type { PrivateModelEndpointService } from "../features/private-endpoint/services/private-model-endpoint.service.ts";
import {
  embeddingHandleForParameters,
  type ExecutionDialect,
  rowNamesModel,
  handleForParameters,
  speaksAnthropicMessages,
} from "../rules/execution-handle.rules.ts";
import {
  getProjectModelProviders,
  type LegacyModelProviderExecution,
  prepareLitellmParams,
} from "../rules/legacy-model-provider.rules.ts";
import { ChatCacheUsageService } from "./chat-cache-usage.service.ts";
import type { ModelCostProject } from "./model-provider-project-scope.service.ts";
import type { ModelProviderUsageMeteringService } from "./model-provider-usage-metering.service.ts";

/**
 * The handle a Codex model executes through, via the AI gateway's Responses endpoint — not this
 * feature's vertical, so a process with no gateway credential passes nothing and the cascade
 * refuses codex models as `model_execution_unavailable`; every other provider is unaffected.
 */
abstract class ModelProviderCodexHandle {
  abstract resolve(input: {
    projectId: string;
    model: string;
    featureKey: string;
  }): Promise<LanguageModel>;
}

/**
 * Returns a Vercel AI SDK model handle for the given project + feature.
 */
type ModelProviderExecutionHandleInput = {
  projectId: string;
  model?: string;
  featureKey?: string;
  /** The project's signed private endpoint headers, when the caller already made them. */
  privateEndpointsHeaders?: PrivateEndpointsHeaders;
  /** Claude on Anthropic or Bedrock takes the Messages route, which carries cache breakpoints. */
  preferMessagesDialect?: boolean;
  /** The online evaluation the call is made for, which its spend row names (ADR-275). */
  onlineEvaluation?: SpendOnlineEvaluation | undefined;
  /** A JSON answer carries its schema to the provider. */
  sendsJsonSchema?: boolean;
  /** The project's cost rules the caller read, to price a call on the customer's own account. */
  projectRates?: readonly ModelCostRate[];
};

/**
 * The operations the resolution cascade below actually calls. Named once so
 * every helper in this file narrows to the same shape instead of each
 * spelling out its own slice of `ModelProviderApi`.
 */
type ModelProviderResolutionGateway = Pick<
  ModelProviderApi,
  | "resolveModelForFeature"
  | "findAlternateModel"
  | "getExecutionProviders"
  | "prepareExecution"
  | "isManagedProvider"
>;

export type ModelProviderExecutionHandleOptions = {
  /** The composed gateway every provider row and prepared credential is read from. */
  modelProviders: ModelProviderResolutionGateway;
  /**
   * The project read that decides whether the id names anything at all.
   */
  projects: ModelCostProject;
  /**
   * Where the execution proxy answers, fully formed: nlpgo's `/go/proxy/v1`.
   */
  executionProxyBaseUrl: string;
  /** The engine hop's shared credential, as the process resolved it. */
  nlpInternalSecret?: string | undefined;
  /**
   * Codex's own road, where the process composed one. Absent means codex
   * models are refused with a typed code — see {@link ModelProviderCodexHandle}.
   */
  codexHandles?: ModelProviderCodexHandle;
  /** Writes each answered call's usage to the spend ledger; absent writes nothing (ADR-193). */
  metering?: Pick<ModelProviderUsageMeteringService, "metered">;
  /** Where the organization's bound hostnames are read, sent to nlpgo with the call (ADR-203). */
  privateEndpoints?: Pick<PrivateModelEndpointService, "headersForProject">;
};

async function resolveModel({
  explicit,
  projectId,
  featureKey,
  modelProviders,
  modelProviderService,
}: {
  explicit: string | undefined;
  projectId: string;
  featureKey: string;
  modelProviders: Record<string, LegacyModelProviderExecution>;
  modelProviderService: ModelProviderResolutionGateway;
}): Promise<string> {
  // 1. Explicit model always wins. A latest alias resolves to the concrete
  //    model here so the provider lookup below reads the real prefix.
  if (explicit) {
    return expandLatestAlias(explicit);
  }

  // 2. The cascade-resolved default for the feature key. Every resolver failure propagates:
  //    `ModelNotConfiguredError` opens the missing-model popup, anything else is unknown.
  const resolved = await modelProviderService.resolveModelForFeature({ projectId, featureKey });
  const providerKey = resolved.model.split("/")[0] ?? "";
  if (modelProviders[providerKey]?.enabled) {
    return resolved.model;
  }

  throw await disabledProviderError({
    resolved,
    providerKey,
    projectId,
    featureKey,
    modelProviders,
    modelProviderService,
  });
}

/**
 * Cascade picked a model but the backing provider is disabled. Silently
 * swapping to another is dangerous — the user thinks they're calling the
 * one they configured — so this is typed for a one-click swap or a settings deep link.
 */
async function disabledProviderError({
  resolved,
  providerKey,
  projectId,
  featureKey,
  modelProviders,
  modelProviderService,
}: {
  resolved: Awaited<ReturnType<ModelProviderApi["resolveModelForFeature"]>>;
  providerKey: string;
  projectId: string;
  featureKey: string;
  modelProviders: Record<string, LegacyModelProviderExecution>;
  modelProviderService: ModelProviderResolutionGateway;
}): Promise<ModelProviderDisabledError> {
  // `resolved.scope` is always non-null on the success path, but the type is
  // loose — narrow here so the typed error stays correct.
  if (resolved.scope === null) {
    throw new Error("resolveModelForFeature returned a null scope");
  }

  const alternate = await modelProviderService
    .findAlternateModel({ projectId, featureKey, skipFromScope: resolved.scope })
    .catch((error: unknown) => {
      if (HandledError.isHandled(error) && error.code === "model_not_configured") return undefined;
      throw error;
    });
  const alternateProviderKey = alternate?.model.split("/")[0] ?? null;

  return new ModelProviderDisabledError({
    featureKey,
    featureDisplayName: resolved.feature.displayName,
    role: resolved.feature.role,
    projectId,
    resolvedScope: resolved.scope,
    resolvedModel: resolved.model,
    providerKey,
    alternate:
      alternate && alternate.scope !== null && alternate.scope !== "project"
        ? {
            scope: alternate.scope,
            model: alternate.model,
            providerKey: alternateProviderKey ?? "",
            providerEnabled: Boolean(
              alternateProviderKey && modelProviders[alternateProviderKey]?.enabled,
            ),
          }
        : null,
  });
}

/**
 * The model-resolution cascade with its collaborators bound once.
 */
export class ModelProviderExecutionHandleService {
  static create(options: ModelProviderExecutionHandleOptions): ModelProviderExecutionHandleService {
    return new ModelProviderExecutionHandleService(options);
  }

  private constructor(private readonly options: ModelProviderExecutionHandleOptions) {}

  static async getVercelAIModel(
    input: ModelProviderExecutionHandleInput & ModelProviderExecutionHandleOptions,
  ): Promise<LanguageModel> {
    return (await ModelProviderExecutionHandleService.prepareVercelAIModel(input)).handle;
  }

  /** The embeddings handle and the model the cascade resolved for an embeddings feature. */
  static async prepareEmbeddingModel(
    input: ModelProviderExecutionHandleInput &
      ModelProviderExecutionHandleOptions & { featureKey: string },
  ): Promise<{
    handle: EmbeddingModel;
    model: string;
    modelProviderId: string;
    projectRates: readonly ModelCostRate[];
  }> {
    const { projectId } = input;
    const resolved = await ModelProviderExecutionHandleService.resolveProvider(input);
    const handle = embeddingHandleForParameters({
      providerKey: resolved.providerKey,
      model: resolved.model,
      parameters: await prepareLitellmParams(input.modelProviders, null, {
        model: resolved.model,
        modelProvider: resolved.modelProvider,
        projectId,
      }),
      executionProxyBaseUrl: input.executionProxyBaseUrl,
      internalSecret: input.nlpInternalSecret,
      privateEndpointsHeaders:
        input.privateEndpointsHeaders ??
        (await input.privateEndpoints?.headersForProject({ projectId })),
    });
    // An empty id leaves the spend ledger to name the row execution picked.
    const modelProviderId = rowNamesModel({ row: resolved.modelProvider, model: resolved.model })
      ? resolved.modelProvider.id
      : "";
    return {
      handle,
      model: resolved.model,
      modelProviderId,
      projectRates: ModelProviderExecutionHandleService.ownAccountRates({ input, resolved }),
    };
  }

  /**
   * The caller's project rules when the call runs on the customer's own provider account; none
   * on a provider LangWatch supplies, whose calls keep the catalogue price (10986).
   */
  private static ownAccountRates({
    input,
    resolved,
  }: {
    input: ModelProviderExecutionHandleInput & ModelProviderExecutionHandleOptions;
    resolved: { providerKey: string; organizationId: string };
  }): readonly ModelCostRate[] {
    if (!input.projectRates?.length) return [];
    const isManaged = input.modelProviders.isManagedProvider({
      organizationId: resolved.organizationId,
      provider: resolved.providerKey,
    });
    return isManaged ? [] : input.projectRates;
  }

  /** The model the cascade resolved and its enabled provider row; refuses a missing one. */
  private static async resolveProvider(
    input: ModelProviderExecutionHandleInput &
      ModelProviderExecutionHandleOptions & { featureKey: string },
  ): Promise<{
    model: string;
    providerKey: string;
    modelProvider: LegacyModelProviderExecution;
    organizationId: string;
  }> {
    const { projectId, model, featureKey } = input;
    const project = await input.projects.findWithTeam(projectId);
    if (!project) {
      throw new Error("Project not found");
    }
    const modelProviders = await getProjectModelProviders(input.modelProviders, projectId);
    const model_ = await resolveModel({
      explicit: model,
      projectId,
      featureKey,
      modelProviders,
      modelProviderService: input.modelProviders,
    });
    const providerKey = model_.split("/")[0] ?? "";
    const modelProvider = modelProviders[providerKey];
    if (!modelProvider) {
      throw new ModelProviderUnavailableError({ providerKey, reason: "not_configured" });
    }
    if (!modelProvider.enabled) {
      throw new ModelProviderUnavailableError({ providerKey, reason: "disabled" });
    }
    return {
      model: model_,
      providerKey,
      modelProvider,
      organizationId: project.team.organizationId,
    };
  }

  /** The handle and the model id the cascade resolved, provider prefixed, for pricing the call. */
  static async prepareVercelAIModel(
    input: ModelProviderExecutionHandleInput & ModelProviderExecutionHandleOptions,
  ): Promise<{
    handle: LanguageModel;
    model: string;
    dialect: ExecutionDialect;
    projectRates: readonly ModelCostRate[];
  }> {
    const { projectId, featureKey = "prompt.create_default" } = input;
    const resolved = await ModelProviderExecutionHandleService.resolveProvider({
      ...input,
      featureKey,
    });
    const { model: model_, providerKey, modelProvider } = resolved;

    // Codex never goes through the nlpgo chat-completions proxy: the codex
    // backend is Responses-only and its OAuth session lives at the AI
    // gateway, so the handle comes from there instead. The branch sits AFTER
    // the existence/enabled guards so an explicit "openai_codex/..." model
    // cannot bypass a disconnected or disabled provider row.
    if (isCodexModel(model_)) {
      if (!input.codexHandles) {
        throw new ModelExecutionUnavailableError({ model: model_, featureKey });
      }

      const handle = await input.codexHandles.resolve({
        projectId,
        model: model_,
        featureKey,
      });
      // A codex call writes no ledger row: its run keeps the caller's rules as before.
      return { handle, model: model_, dialect: "chat", projectRates: input.projectRates ?? [] };
    }

    const litellmParams = await prepareLitellmParams(input.modelProviders, null, {
      model: model_,
      modelProvider,
      projectId,
    });

    const dialect: ExecutionDialect =
      input.preferMessagesDialect && speaksAnthropicMessages(model_)
        ? "anthropic_messages"
        : "chat";
    const sent = handleForParameters({
      providerKey,
      dialect,
      sendsJsonSchema: input.sendsJsonSchema,
      model: model_,
      parameters: litellmParams,
      executionProxyBaseUrl: input.executionProxyBaseUrl,
      internalSecret: input.nlpInternalSecret,
      privateEndpointsHeaders:
        input.privateEndpointsHeaders ??
        (await input.privateEndpoints?.headersForProject({ projectId })),
    });
    const handle = dialect === "chat" ? ChatCacheUsageService.create().withCacheWrites(sent) : sent;
    const projectRates = ModelProviderExecutionHandleService.ownAccountRates({ input, resolved });
    const metered = input.metering
      ? input.metering.metered(handle, {
          projectId,
          model: model_,
          // An empty id leaves the spend ledger to name the row execution picked.
          modelProviderId: rowNamesModel({ row: modelProvider, model: model_ })
            ? modelProvider.id
            : "",
          featureKey,
          onlineEvaluation: input.onlineEvaluation,
          ...(projectRates.length > 0 ? { projectRates } : {}),
        })
      : handle;
    return { handle: metered, model: model_, dialect, projectRates };
  }

  resolve(input: ModelProviderExecutionHandleInput): Promise<LanguageModel> {
    return ModelProviderExecutionHandleService.getVercelAIModel({ ...this.options, ...input });
  }

  resolveEmbedding(input: ModelProviderExecutionHandleInput & { featureKey: string }): Promise<{
    handle: EmbeddingModel;
    model: string;
    modelProviderId: string;
    projectRates: readonly ModelCostRate[];
  }> {
    return ModelProviderExecutionHandleService.prepareEmbeddingModel({ ...this.options, ...input });
  }

  resolveWithModel(input: ModelProviderExecutionHandleInput): Promise<{
    handle: LanguageModel;
    model: string;
    dialect: ExecutionDialect;
    projectRates: readonly ModelCostRate[];
  }> {
    return ModelProviderExecutionHandleService.prepareVercelAIModel({
      ...this.options,
      sendsJsonSchema: true,
      ...input,
    });
  }
}
