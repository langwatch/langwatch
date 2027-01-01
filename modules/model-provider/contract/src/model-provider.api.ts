import type { Authorization } from "@langwatch/authorization";
import { moduleApi } from "@langwatch/module";
import type { z } from "zod";

import type { DecisionModelResolution } from "./catalog/decision-models.ts";
import type { CostRuleMatchingSpansPreview, ModelLimits } from "./model-cost-preview.ts";
import type { PlatformProviderEntry } from "./model-provider-platform-chain.ts";
import type {
  ModelProviderCodexSignInCompletion,
  ModelProviderCodexSignInCompletionInput,
  modelProviderCodexSignInStartSchema,
} from "./model-provider.trpc-schemas.ts";
import type {
  Model,
  ModelCost,
  ModelCostEstimateInput,
  ModelCostListInput,
  ModelCostListRow,
  ModelDefaultApiKeyScopeCheck,
  ModelDefaultConfig,
  ModelDefaultEffective,
  ModelDefaultInheritedValues,
  ModelDefaultResolveInput,
  ModelDefaultScope,
  ModelDefaultSnapshot,
  ModelProvider,
  ModelProviderSave,
  ModelProviderAlternateResolution,
  ModelProviderCodexGatewayRefresh,
  ModelProviderCodexGatewayRefreshInput,
  ModelProviderCodexStatus,
  ModelProviderCodexStatusInput,
  ModelProviderCredentialVerdict,
  ModelProviderExecution,
  ModelProviderExecutionParameters,
  ModelProviderEmbeddingInput,
  ModelProviderEmbeddingResult,
  ModelProviderExecutionPrepareInput,
  ModelProviderJudgeStructuredInput,
  ModelProviderJudgeStructuredResult,
  ModelProviderStructuredGenerationInput,
  ModelProviderTextGenerationInput,
  ModelProviderListOrganizationInput,
  ModelProviderListProjectInput,
  ModelProviderRequester,
  ModelProviderResolution,
  ModelProviderScope,
  ModelProviderSummary,
  TranslateInput,
  TranslateOutput,
} from "./model-provider.ts";
import type { BuiltInModel, DecisionModelChoice } from "./model-selection.ts";
import type {
  LangevalsModelCall,
  OrganizationPrivateModelEndpoint,
  PrivateEndpointBindingWire,
  PrivateEndpointsHeaders,
  PrivateModelEndpointBinding,
  PrivateModelEndpointBindInput,
  PrivateModelEndpointRebindInput,
  PrivateModelEndpointRegisterInput,
  PrivateModelEndpointRemoveInput,
  PrivateModelEndpointUnbindInput,
  PrivateModelEndpointUpdateInput,
  StaffPrivateModelEndpoint,
} from "./private-model-endpoint.ts";

export interface ModelProviderCaller {
  readonly id: string;
}

/** What an evaluator's model block is prepared from. */
export interface ModelProviderEvaluatorModelEnvInput {
  projectId: string;
  model: string;
  embeddings: boolean;
  settings?: Readonly<Record<string, unknown>>;
}

/** An evaluator's model block, and the headers langevals must be posted to with for it. */
export interface ModelProviderEvaluatorModelEnv {
  env: Record<string, string>;
  headers: Record<string, string>;
}

export interface ModelProviderWriteRequest {
  readonly id?: string;
  readonly projectId?: string;
  readonly organizationId?: string;
  readonly provider: string;
  readonly name?: string;
  readonly enabled: boolean;
  readonly defaultModel?: string;
  readonly customKeys?: Record<string, unknown> | null;
  readonly customModels?: Model[] | null;
  readonly customEmbeddingsModels?: Model[] | null;
  readonly clearedSecrets?: string[];
  readonly extraHeaders?: { key: string; value?: string; storedKey?: string }[] | null;
  readonly routingHandle?: string | null;
  readonly langySkipPermissionsModels?: string[] | null;
  readonly scopes?: ModelDefaultScope[];
  readonly rateLimitRpm?: number | null;
  readonly rateLimitTpm?: number | null;
  readonly rateLimitRpd?: number | null;
  readonly fallbackPriorityGlobal?: number | null;
  readonly providerConfig?: Record<string, unknown> | null;
}

/** A new row a key adds in its organization; `scopes` left out means the whole organization. */
export interface ModelProviderCreateRequest extends Omit<
  ModelProviderWriteRequest,
  "id" | "projectId" | "organizationId"
> {
  readonly organizationId: string;
  readonly requestedBy: ModelProviderRequester;
}

export interface ModelProviderDeleteRequest {
  readonly id?: string;
  readonly projectId?: string;
  readonly organizationId?: string;
  readonly provider: string;
}

export interface ModelProviderTestConnectionRequest {
  readonly projectId?: string;
  readonly organizationId?: string;
  readonly modelProviderId: string;
}

export interface ModelDefaultSnapshotRequest {
  readonly projectId: string;
}
export interface ModelDefaultAssignmentRequest {
  readonly scope: ModelDefaultScope;
  readonly key: string;
  readonly model: string | null;
}
export interface ModelDefaultConfigWriteRequest {
  readonly id?: string;
  readonly config?: Record<string, string>;
  readonly scopes?: ModelDefaultScope[];
}
export interface ModelDefaultDeleteRequest {
  readonly id: string;
}
export interface ModelCostWriteRequest {
  readonly id?: string;
  readonly projectId: string;
  readonly scopeType?: "ORGANIZATION" | "TEAM" | "PROJECT";
  readonly scopeId?: string;
  readonly model: string;
  readonly regex: string;
  readonly inputCostPerToken?: number | null;
  readonly outputCostPerToken?: number | null;
  readonly cacheReadCostPerToken?: number | null;
  readonly cacheCreationCostPerToken?: number | null;
  readonly cacheCreation1hCostPerToken?: number | null;
}
export interface ModelCostDeleteRequest {
  readonly projectId: string;
  readonly id: string;
}
/**
 * A credential the caller has just typed, probed before anything stores it.
 * The tenant is what the probe is authorized against: the project when one is
 * named, the organization otherwise.
 */
export interface ModelProviderCredentialProbeRequest {
  readonly projectId?: string;
  readonly organizationId?: string;
  readonly provider: string;
  readonly customKeys: Record<string, string>;
  /** The model about to run on it; Azure probes this deployment and skips without one. */
  readonly model?: string;
}
/** A credential that is already stored, probed against a base URL. */
export interface ModelProviderStoredCredentialProbeRequest {
  readonly projectId: string;
  readonly provider: string;
  readonly customBaseUrl?: string;
}

/** The browser playground request, including the project whose provider it drives. */
export interface ModelProviderPlaygroundRequest {
  readonly projectId: string;
  readonly model: string;
  readonly systemPrompt?: string | null;
  readonly messages: readonly unknown[];
}

export type ModelProviderPlaygroundStatus = 200 | 400 | 401;

/** A transport-neutral completion stream; the process REST adapter frames it as a Response. */
export interface ModelProviderPlaygroundCompletion {
  readonly status: ModelProviderPlaygroundStatus;
  readonly mediaType: "text/plain" | "application/json";
  readonly headers: Readonly<Record<string, string>>;
  readonly body: AsyncIterable<Uint8Array>;
}
/** Codex step 1: the device code the browser shows, and how often to poll. */
export type ModelProviderCodexDeviceSignIn = Readonly<
  z.infer<typeof modelProviderCodexSignInStartSchema>
>;
/** The rule a customer is still typing, priced against the spans it matches. */
export interface ModelCostPreviewRequest {
  readonly projectId: string;
  readonly regex: string;
  readonly model?: string;
  readonly inputCostPerToken?: number;
  readonly outputCostPerToken?: number;
  readonly cacheReadCostPerToken?: number;
  readonly cacheCreationCostPerToken?: number;
  readonly cacheCreation1hCostPerToken?: number;
}
/** How many default model configs of one organization name one model. */
export type ModelDefaultModelCount = Readonly<{
  model: string;
  organizationId: string;
  configs: number;
}>;

/**
 * What the install-wide usage report reads here (ADR-156, section 10): the
 * providers configured, by name only (never a key, endpoint or deployment),
 * and when the first was added, in epoch milliseconds.
 */
export interface ModelProviderUsageCount {
  readonly providers: string[];
  readonly firstModelProviderAt?: number;
}

/**
 * One provider row as a staff investigation reads it (ADR-202): its settings, whether a key is
 * stored and a short fingerprint of it, never key material or the row's own name. Times are
 * epoch milliseconds.
 */
export interface ModelProviderOpsFacts {
  readonly id: string;
  readonly provider: string;
  readonly scopes: readonly ModelProviderScope[];
  readonly enabled: boolean;
  readonly fallbackPriority: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly hasStoredKey: boolean;
  /** A keyed hash of the secret key fields, per organization; null when none can be read. */
  readonly keyFingerprint: string | null;
}

/**
 * How one Azure or Vertex AI row is connected, for a staff read (ADR-202): what the row itself
 * saves, never an address, key, header or project. A row whose settings this process cannot
 * decrypt is not `readable`, and says null for each of them.
 */
export type ModelProviderConnectionFacts = Readonly<{
  id: string;
  /** False for a row switched off or removed, which nothing dispatches to. */
  enabled: boolean;
  readable: boolean;
}> &
  (
    | Readonly<{
        provider: "azure";
        /** An Azure OpenAI resource address is saved. */
        directEndpointSet: boolean | null;
        /** The address of a gateway of the customer's own is saved. */
        ownGatewaySet: boolean | null;
        /** A model is mapped to a deployment with another name; never which. */
        deploymentNameDiffers: boolean;
      }>
    | Readonly<{
        provider: "vertex_ai";
        /** The saved location; "invalid" for one that names no Google Cloud region. */
        region: string | null;
      }>
  );

/** One provider row's custom keys, decrypted, with the row facts a keyless caller scopes by. */
export type ModelProviderCustomKeys = Pick<ModelProvider, "id" | "provider" | "organizationId"> &
  Readonly<{ customKeys: Record<string, unknown> }>;

/** A listed provider and the model ids its own model list answers with, null when unknown. */
export type ModelProviderWithServedModels = ModelProviderSummary & {
  servedModels: string[] | null;
};

/** Callable model-provider operations shared by process peers after composition. */
export interface ModelProviderApi {
  estimateCost(input: ModelCostEstimateInput): number;
  listForProject(input: ModelProviderListProjectInput): Promise<ModelProviderSummary[]>;
  /**
   * Every saved row in the project's scope chain, unfiltered and keys masked; empty for a
   * missing project.
   */
  findAllAccessibleForProject(
    input: ModelProviderListProjectInput,
  ): Promise<ModelProviderSummary[]>;
  listForOrganization(input: ModelProviderListOrganizationInput): Promise<ModelProviderSummary[]>;
  getForProject(
    input: ModelProviderListProjectInput & { provider?: string },
  ): Promise<Record<string, ModelProviderSummary>>;
  findProviderForProject(input: {
    projectId: string;
    provider: string;
  }): Promise<ModelProvider | null>;
  findRowServingModel(input: {
    projectId: string;
    provider: string;
    model: string;
  }): Promise<ModelProvider | null>;
  getExecutionProviders(
    input: ModelProviderListProjectInput,
  ): Promise<Record<string, ModelProviderExecution>>;
  /**
   * `listForProject`, each row carrying the bare ids its provider's own model list answers with
   * (cached per credential), or null when the provider was not asked or did not answer.
   */
  listForProjectWithServedModels(
    input: ModelProviderListProjectInput,
  ): Promise<ModelProviderWithServedModels[]>;
  prepareExecution(
    input: ModelProviderExecutionPrepareInput,
  ): Promise<ModelProviderExecutionParameters>;
  /**
   * The parameters langevals calls `model` with, and the headers to post to langevals with. A
   * call whose base URL host is bound goes through nlpgo's proxy (ADR-203); any other is unchanged.
   */
  prepareLangevalsExecution(input: ModelProviderExecutionPrepareInput): Promise<LangevalsModelCall>;
  /**
   * The `X_LITELLM_*` (or `X_LITELLM_EMBEDDINGS_*`) block an evaluator calls `model` with, and the
   * headers to post to langevals with; throws `EvaluatorConfigError` when the provider is
   * unconfigured, disabled or does not serve the model.
   */
  prepareEvaluatorModelEnv(
    input: ModelProviderEvaluatorModelEnvInput,
  ): Promise<ModelProviderEvaluatorModelEnv>;
  /**
   * Throws the `EvaluatorConfigError` `prepareEvaluatorModelEnv` throws for a judge `model` whose
   * provider is unconfigured, disabled or does not serve it. A caller that already read the
   * project's `providers` passes them, so that they are not read again.
   */
  assertEvaluatorModelEnabled(input: {
    projectId: string;
    model: string;
    providers?: Readonly<Record<string, ModelProviderExecution>>;
  }): Promise<void>;
  /** Resolves a feature's configured model and returns schema-validated structured data. */
  generateStructured(input: ModelProviderStructuredGenerationInput): Promise<unknown>;
  /**
   * One judge verdict (ADR-236): the object parsed by `schema`, the usage, the model and the cost
   * priced by the project's rules then the catalogue. Media to a text-only model refuses as
   * `model_input_unsupported`; a provider or schema failure as `ai_call_failed`.
   */
  judgeStructured<Schema extends z.ZodType>(
    input: ModelProviderJudgeStructuredInput<Schema>,
  ): Promise<ModelProviderJudgeStructuredResult<z.infer<Schema>>>;
  /**
   * Runs a feature's plain-text completion on its configured model. Throws
   * `ModelNotConfiguredError` when nothing resolves, `AiCallFailedError` when the provider fails.
   */
  generateText(input: ModelProviderTextGenerationInput): Promise<{ text: string }>;
  /**
   * Embeds texts with a feature's configured embeddings model, in calls of 100, 4 in flight.
   * Throws `ModelNotConfiguredError` when nothing resolves, `AiCallFailedError` when it fails,
   * and `EmbeddingsSpentError` (that failure plus its cost) when priced batches answered first.
   */
  embedTexts(input: ModelProviderEmbeddingInput): Promise<ModelProviderEmbeddingResult>;
  /** Streams one browser playground completion through the configured execution proxy. */
  runPlaygroundCompletion(
    input: ModelProviderPlaygroundRequest,
  ): Promise<ModelProviderPlaygroundCompletion>;
  /** Stores or replaces a provider row and answers it with its credentials masked. */
  upsert(input: ModelProviderWriteRequest, by: ModelProviderCaller): Promise<ModelProviderSave>;
  /**
   * The write a key makes, which names no person to authorize it against: the
   * permission the door asked at the project (or, with no project, the
   * organization) is the whole gate. Answers the row with its credentials masked.
   */
  upsertUnattributed(
    input: ModelProviderWriteRequest & { requestedBy: ModelProviderRequester },
  ): Promise<ModelProviderSave>;
  /** Adds a row a key asks for, never writing over one the organization already holds. */
  createUnattributed(input: ModelProviderCreateRequest): Promise<ModelProviderSave>;
  delete(input: ModelProviderDeleteRequest, by: ModelProviderCaller): Promise<void>;
  /**
   * Probes a credential the caller supplied, after checking they may write
   * the tenant they named. Nothing downstream re-authorizes: the probe goes
   * straight to the provider with those keys, so this check IS the authorization.
   */
  validateApiKey(
    input: ModelProviderCredentialProbeRequest,
    by: ModelProviderCaller,
  ): Promise<ModelProviderCredentialVerdict>;
  /** Probes the stored (or environment-fed) credential against a base URL. */
  validateStoredKey(
    input: ModelProviderStoredCredentialProbeRequest,
    by: ModelProviderCaller,
  ): Promise<ModelProviderCredentialVerdict>;
  /** Starts the project's one live device sign-in, bound to `by` (ADR-002). */
  startCodexDeviceSignIn(
    input: Readonly<{ projectId: string }>,
    by: ModelProviderCaller,
  ): Promise<ModelProviderCodexDeviceSignIn>;
  /** Polls the starter's sign-in; saves only when the approver is the starter (ADR-002). */
  completeCodexDeviceSignIn(
    input: ModelProviderCodexSignInCompletionInput,
    by: ModelProviderCaller,
  ): Promise<ModelProviderCodexSignInCompletion>;
  testConnection(
    input: ModelProviderTestConnectionRequest,
    by: ModelProviderCaller,
  ): Promise<ModelProviderCredentialVerdict>;
  getCodexStatus(input: ModelProviderCodexStatusInput): Promise<ModelProviderCodexStatus>;
  refreshCodexForGateway(
    input: ModelProviderCodexGatewayRefreshInput,
  ): Promise<ModelProviderCodexGatewayRefresh>;
  isManagedProvider(input: { organizationId: string; provider: string }): boolean;
  getDefaultSnapshot(
    input: ModelDefaultSnapshotRequest,
    by: ModelProviderCaller,
  ): Promise<ModelDefaultSnapshot>;
  /**
   * The same snapshot read as nobody, for a project credential that names no
   * person. What a snapshot shows is filtered by what its reader may see, and
   * there is no reader here.
   */
  getDefaultSnapshotUnattributed(input: ModelDefaultSnapshotRequest): Promise<ModelDefaultSnapshot>;
  getInheritedValues(input: {
    projectId: string;
    scopes: ModelDefaultScope[];
    excludeConfigId?: string;
  }): Promise<ModelDefaultInheritedValues>;
  findResolvedDefault(input: ModelDefaultResolveInput): Promise<ModelDefaultEffective | null>;
  resolveModelForFeature(input: ModelDefaultResolveInput): Promise<ModelProviderResolution>;
  /**
   * What the project's Instant Evals run on, or `model` when a caller picked one: LangWatch's
   * classifier, or the organization's own decision model with its key. One that cannot run
   * answers `own_unavailable`, never `langwatch`; a non-decision model id is ignored (ADR-182).
   */
  resolveDecisionModel(input: {
    projectId: string;
    model?: string;
  }): Promise<DecisionModelResolution>;
  /** The decision models this project may be offered, hosted first; see `resolveDecisionModel`. */
  listDecisionModelsForProject(input: {
    projectId: string;
  }): Promise<readonly DecisionModelChoice[]>;
  /**
   * The decision models a Default models config on these scopes may hold, hosted first: an own
   * one only when it runs from every scope's own chain. Scopes outside the project's
   * organization are refused.
   */
  listDecisionModelsForScopes(input: {
    projectId: string;
    scopes: readonly ModelDefaultScope[];
  }): Promise<readonly BuiltInModel[]>;
  findAlternateModel(input: {
    projectId: string;
    featureKey: string;
    skipFromScope: ModelProviderResolution["scope"];
  }): Promise<ModelProviderAlternateResolution>;
  setDefault(input: ModelDefaultAssignmentRequest, by: ModelProviderCaller): Promise<void>;
  saveDefaultConfig(
    input: ModelDefaultConfigWriteRequest,
    by: ModelProviderCaller,
  ): Promise<ModelDefaultConfig>;
  assertApiKeyMayWriteDefaultScopes(input: ModelDefaultApiKeyScopeCheck): Promise<void>;
  findDefaultConfig(input: { id: string }): Promise<ModelDefaultConfig | null>;
  deleteDefaultConfig(input: ModelDefaultDeleteRequest, by: ModelProviderCaller): Promise<void>;
  listCosts(input: ModelCostListInput): Promise<ModelCost[]>;
  /** Stored rules, most specific first, then every static catalogue rate: main's listing. */
  listCostsWithCatalogue(input: ModelCostListInput): Promise<ModelCostListRow[]>;
  /** The registry's context-window and output ceilings, or null when it names no such model. */
  findModelLimits(input: { model: string }): ModelLimits | null;
  /** What a cost rule the caller is still typing would match, over the recent window. */
  previewCostRuleMatchingSpans(
    input: ModelCostPreviewRequest,
    options?: { authorization?: Authorization },
  ): Promise<CostRuleMatchingSpansPreview>;
  upsertCost(input: ModelCostWriteRequest, by: ModelProviderCaller): Promise<ModelCost>;
  deleteCost(input: ModelCostDeleteRequest, by: ModelProviderCaller): Promise<void>;
  translate(input: TranslateInput): Promise<TranslateOutput>;
  applyCodexCodingDefaults(
    input: { scopes: readonly ModelDefaultScope[] },
    by: ModelProviderCaller,
  ): Promise<void>;
  /**
   * The providers this deployment holds its own keys for, in dispatch order
   * (ADR-156 section 8); empty where it holds none. Asked by a peer dispatching
   * on LangWatch's behalf — the gateway, for a license's managed key.
   */
  platformProviderChain(): Promise<PlatformProviderEntry[]>;
  /** The usage report's figures (ADR-156, section 10). */
  /** Enabled providers attached to any of the scopes; main's personal-key eligibility count. */
  countEnabledInScopes(input: {
    scopes: readonly { scopeType: "ORGANIZATION" | "TEAM" | "PROJECT"; scopeId: string }[];
  }): Promise<number>;
  /** The distinct provider keys of those same providers; main's aiTools provider availability. */
  findEnabledProviderKeysInScopes(input: {
    scopes: readonly { scopeType: "ORGANIZATION" | "TEAM" | "PROJECT"; scopeId: string }[];
  }): Promise<string[]>;
  /** How many of these providers sit on the organization, its teams or its projects. */
  countInOrganization(input: {
    organizationId: string;
    modelProviderIds: readonly string[];
  }): Promise<number>;
  countUsage(input: { organizationIds: readonly string[] }): Promise<ModelProviderUsageCount>;
  /** Default model configs that name one of the models, across every organization. */
  countDefaultsByModel(input: { models: readonly string[] }): Promise<ModelDefaultModelCount[]>;
  /** Every row of the organization, at any of its scopes, as staff investigation reads it. */
  findOpsFactsForOrganization(input: { organizationId: string }): Promise<ModelProviderOpsFacts[]>;
  /** How each Azure and Vertex AI row of the organization is connected, oldest first (ADR-202). */
  findConnectionFactsForOrganization(input: {
    organizationId: string;
  }): Promise<ModelProviderConnectionFacts[]>;
  /**
   * One row's decrypted custom keys, for a peer with no session to authorize with (the gateway's
   * signed webhook and voice reconciler). Throws `ModelProviderNotFoundError` for an unknown id
   * and `ModelProviderCustomKeysMissingError` for a row that stores none.
   */
  getCustomKeys(input: { modelProviderId: string }): Promise<ModelProviderCustomKeys>;
  /**
   * The keys the AI gateway runs a row with: its stored keys, plus for a managed Bedrock
   * organization the customer role's session and private endpoint (as the runtime endpoint key).
   */
  getGatewayCustomKeys(input: { modelProviderId: string }): Promise<ModelProviderCustomKeys>;
  /**
   * Names the window the organization's minted managed sessions belong to, so the gateway's
   * config version moves before a session expires. Empty for an organization with none.
   */
  getGatewayKeysEpoch(input: { organizationId: string }): string;

  // ── private model endpoints (ADR-203) ───────────────────────────────────
  /**
   * The organization's hostname bindings in the wire shape nlpgo and the gateway read; empty when
   * it has none. Only model calls send these: never HTTP blocks, webhooks or agent targets.
   */
  privateEndpointBindingsForOrganization(input: {
    organizationId: string;
  }): Promise<PrivateEndpointBindingWire[]>;
  /** The same, for the organization a project belongs to; empty for an unknown project. */
  privateEndpointBindingsForProject(input: {
    projectId: string;
  }): Promise<PrivateEndpointBindingWire[]>;
  /**
   * A project's bindings for nlpgo (ADR-203), signed for it, plus the project id; valid for
   * `ttlSeconds` (default 15 min). Empty when nothing is bound; throws
   * `private_model_endpoints_unavailable` when bindings exist and no signing key is set.
   */
  privateEndpointsHeadersForProject(input: {
    projectId: string;
    ttlSeconds?: number | undefined;
  }): Promise<PrivateEndpointsHeaders>;
  /** The organization's endpoints and bound hostnames, never their addresses. */
  listPrivateEndpointsForOrganization(input: {
    organizationId: string;
  }): Promise<OrganizationPrivateModelEndpoint[]>;
  /** Binds a hostname to one of the organization's own endpoints; another's is not found. */
  bindPrivateEndpointHostname(
    input: PrivateModelEndpointBindInput,
    by: ModelProviderCaller,
  ): Promise<PrivateModelEndpointBinding>;
  rebindPrivateEndpointHostname(
    input: PrivateModelEndpointRebindInput,
  ): Promise<PrivateModelEndpointBinding>;
  unbindPrivateEndpointHostname(input: PrivateModelEndpointUnbindInput): Promise<{ id: string }>;
  /** Ops: one organization's endpoints with their addresses. */
  listPrivateEndpointsForStaff(input: {
    organizationId: string;
  }): Promise<StaffPrivateModelEndpoint[]>;
  registerPrivateEndpoint(
    input: PrivateModelEndpointRegisterInput,
    by: ModelProviderCaller,
  ): Promise<StaffPrivateModelEndpoint>;
  updatePrivateEndpoint(input: PrivateModelEndpointUpdateInput): Promise<StaffPrivateModelEndpoint>;
  /** Removes the endpoint and every binding to it. */
  removePrivateEndpoint(input: PrivateModelEndpointRemoveInput): Promise<{ id: string }>;
}

export const ModelProviderApi = moduleApi<ModelProviderApi>()("model-provider");
