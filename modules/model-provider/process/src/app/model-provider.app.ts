import { ApiKeyApi } from "@langwatch/api-key-contract";
import type { Authorization } from "@langwatch/authorization";
import { AuthzApi } from "@langwatch/authz-contract";
import { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { ManagedProviderApi } from "@langwatch/enterprise-managed-provider-contract";
import type { EventingCommands } from "@langwatch/eventing";
/**
 * The model-provider feature's application: what `modelProvider.*`, `llmModelCost.*` and
 * `translate.*` all call, so caller attribution and Codex-role defaults are written once.
 */
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  CODEX_DEFAULT_MODEL,
  findFeatureByKey,
  ModelCostPreviewUnavailableError,
  ModelProviderAnchorRequiredError,
  ModelProviderApi,
  type ModelCostDeleteRequest,
  type ModelCostWriteRequest,
  type ModelDefaultAssignmentRequest,
  type ModelDefaultConfigWriteRequest,
  type ModelDefaultDeleteRequest,
  type ModelDefaultSnapshotRequest,
  type CostRuleMatchingSpansPreview,
  type ModelCostPreviewRequest,
  type ModelLimits,
  type ModelProviderCaller,
  type ModelProviderCodexSignInCompletion,
  type ModelProviderCodexSignInCompletionInput,
  type LangevalsModelCall,
  type ModelProviderEvaluatorModelEnv,
  type ModelProviderEvaluatorModelEnvInput,
  type ModelProviderCodexDeviceSignIn,
  type ModelProviderCredentialProbeRequest,
  type ModelProviderStoredCredentialProbeRequest,
  type ModelProviderDeleteRequest,
  type ModelProviderTestConnectionRequest,
  type ModelProviderRequester,
  type ModelProviderWriteRequest,
  type ModelProviderCreateRequest,
  type ModelCost,
  type ModelCostEstimateInput,
  type ModelCostListInput,
  type ModelCostListRow,
  type ModelDefaultApiKeyScopeCheck,
  type ModelDefaultConfig,
  type ModelDefaultEffective,
  type ModelDefaultInheritedValues,
  type ModelDefaultResolveInput,
  type ModelDefaultScope,
  type ModelDefaultSnapshot,
  type ModelProvider,
  type ModelProviderSave,
  type ModelProviderAlternateResolution,
  type ModelProviderCodexGatewayRefresh,
  type ModelProviderCodexGatewayRefreshInput,
  type ModelProviderCodexStatus,
  type ModelProviderCodexStatusInput,
  type ModelProviderCredentialVerdict,
  type ModelProviderExecution,
  type ModelProviderExecutionParameters,
  type ModelProviderExecutionPrepareInput,
  type ModelProviderJudgeStructuredInput,
  type ModelProviderJudgeStructuredResult,
  type ModelProviderJudgeWithToolsInput,
  type ModelProviderJudgeWithToolsResult,
  type ModelProviderStructuredGenerationInput,
  type ModelProviderTextGenerationInput,
  type ModelProviderEmbeddingInput,
  type ModelProviderEmbeddingResult,
  type ModelProviderPlaygroundCompletion,
  type ModelProviderPlaygroundRequest,
  type ModelProviderListOrganizationInput,
  type ModelProviderListProjectInput,
  type ModelProviderWithServedModels,
  type BuiltInModel,
  type DecisionModelChoice,
  type DecisionModelResolution,
  type ModelProviderResolution,
  type ModelProviderSummary,
  type TranslateInput,
  type TranslateOutput,
  modelProviderConfig,
  type ModelProviderServerConfig,
  type PlatformProviderEntry,
  type ModelProviderOpsFacts,
  type ModelDefaultModelCount,
  type ModelProviderUsageCount,
  type ModelProviderCustomKeys,
  type OrganizationPrivateModelEndpoint,
  type PrivateEndpointBindingWire,
  type PrivateEndpointsHeaders,
  type PrivateModelEndpointBinding,
  type PrivateModelEndpointBindInput,
  type PrivateModelEndpointRebindInput,
  type PrivateModelEndpointRegisterInput,
  type PrivateModelEndpointRemoveInput,
  type PrivateModelEndpointUnbindInput,
  type PrivateModelEndpointUpdateInput,
  type StaffPrivateModelEndpoint,
} from "@langwatch/model-provider-contract";
import { NotificationService } from "@langwatch/notification-contract";
import { createLogger } from "@langwatch/observability";
import { OrganizationApi } from "@langwatch/organization-contract";
import type { FeatureSetup } from "@langwatch/process";
import { ProjectApi } from "@langwatch/project-contract";
import { SecretApi } from "@langwatch/secret-contract";
import {
  anthropicApiKey,
  apiKeyPepper,
  credentialsSecret,
  geminiApiKey,
  intoKeyPepper,
  nlpInternalSecret,
  openAiApiKey,
  Secret,
  sessionSecret,
} from "@langwatch/secrets";
import { UserApi } from "@langwatch/user-contract";
import type { z } from "zod";

import type { ModelProviderCodexGatewayPing } from "../channels/model-provider-codex-gateway-ping.channel.ts";
import {
  executionProxyBaseUrlOf,
  UNCONFIGURED_EXECUTION_PROXY,
  type ModelProviderConnectionPing,
} from "../channels/model-provider-connection-ping.channel.ts";
import type {
  ModelProviderChannels,
  ModelProviderSpend,
} from "../channels/model-provider.channels.ts";
import {
  buildModelProviderPlatformSpendPipeline,
  type ModelProviderPlatformSpendPipeline,
} from "../eventing/model-provider-platform-spend.pipeline.ts";
import { CodexAccountService } from "../features/codex/services/codex-account.service.ts";
import {
  CodexDeviceSignInService,
  type CodexDeviceIssuer,
} from "../features/codex/services/codex-device-sign-in.service.ts";
import {
  CodexOAuthModelProviderTokenRefresherService,
  type CodexTokenRefresher,
} from "../features/codex/services/codex-oauth-model-provider-token-refresher.service.ts";
import {
  HttpModelProviderCredentialProbeService,
  type ModelProviderCredentialProbe,
} from "../features/credential-probe/services/http-model-provider-credential-probe.service.ts";
import { SsrfModelProviderEgressService } from "../features/credential-probe/services/ssrf-model-provider-egress.service.ts";
import {
  WindowedModelProviderConnectionRateLimiterService,
  type ModelProviderConnectionRateLimiter,
} from "../features/credential-probe/services/windowed-model-provider-connection-rate-limiter.service.ts";
import { ModelProviderEvaluatorModelEnvService } from "../features/defaults/services/model-provider-evaluator-model-env.service.ts";
import {
  ModelCostPreviewService,
  type ModelCostPreviewSpanReader,
} from "../features/model-cost/services/model-cost-preview.service.ts";
import { ModelCostRegexSafetyService } from "../features/model-cost/services/model-cost-regex-safety.service.ts";
import { ModelLimitsService } from "../features/model-cost/services/model-limits.service.ts";
import { PrivateModelEndpointService } from "../features/private-endpoint/services/private-model-endpoint.service.ts";
import {
  HttpModelProviderModelListService,
  type ModelProviderModelList,
} from "../features/served-models/services/http-model-provider-model-list.service.ts";
import { ModelProviderModelImportService } from "../features/served-models/services/model-provider-model-import.service.ts";
import { ModelProviderServedModelsService } from "../features/served-models/services/model-provider-served-models.service.ts";
import type { ModelProviderRepositories } from "../repositories/model-provider.repositories.ts";
import { opsFingerprintKeyOf } from "../rules/model-provider-ops.rules.ts";
import { AiCallFailureService } from "../services/ai-call-failure.service.ts";
import { ManagedModelProviderGatewayService } from "../services/managed-model-provider-gateway.service.ts";
import { ModelProviderAuthorizationService } from "../services/model-provider-authorization.service.ts";
import { ModelProviderEmbeddingService } from "../services/model-provider-embedding.service.ts";
import { ModelProviderExecutionHandleService } from "../services/model-provider-execution-handle.service.ts";
import { ModelProviderJudgeStructuredService } from "../services/model-provider-judge-structured.service.ts";
import { ModelProviderJudgeWithToolsService } from "../services/model-provider-judge-with-tools.service.ts";
import { ModelProviderKeysService } from "../services/model-provider-keys.service.ts";
import { ModelProviderLangevalsExecutionService } from "../services/model-provider-langevals-execution.service.ts";
import { ModelProviderOpsFactsService } from "../services/model-provider-ops-facts.service.ts";
import { ModelProviderPlatformSpendHandOffService } from "../services/model-provider-platform-spend-hand-off.service.ts";
import { ModelProviderPlaygroundService } from "../services/model-provider-playground.service.ts";
import { ModelProviderStructuredGenerationService } from "../services/model-provider-structured-generation.service.ts";
import { ModelProviderTextGenerationService } from "../services/model-provider-text-generation.service.ts";
import { ModelProviderUsageMeteringService } from "../services/model-provider-usage-metering.service.ts";
import { ModelProviderWriteAuthorizationService } from "../services/model-provider-write-authorization.service.ts";
import { ModelProviderService as ModelProviderGateway } from "../services/model-provider.service.ts";
import { PlatformProviderChainService } from "../services/platform-provider-chain.service.ts";
import {
  PrefixedModelProviderIdService,
  type ModelProviderIdType,
} from "../services/prefixed-model-provider-id.service.ts";
import {
  RegistryModelProviderCatalogService,
  type ModelProviderCatalog,
} from "../services/registry-model-provider-catalog.service.ts";
import {
  VercelAiModelTranslationService,
  type ModelTranslation,
} from "../services/vercel-ai-model-translation.service.ts";

/** The feature key the translation call is priced and routed under. */
const TRANSLATE_FEATURE_KEY = "translate.text";

/**
 * The collaborators the module composes in `create`: its registry, egress fence, identifier
 * format, OAuth issuer, counters and span reader. None is another module's service; a test
 * hands its own through `createForTesting`.
 */
export interface ModelProviderInfrastructure {
  /** The provider registry, and the system credentials this deployment holds. */
  catalog: ModelProviderCatalog;
  /** How a resolved model is executed, for the translation call. */
  translation: ModelTranslation;
  /** The one real generation Test Connection sends to the provider. */
  connectionPing: ModelProviderConnectionPing;
  /** The same ping for Codex, through the AI gateway on the project's virtual key. */
  codexGatewayPing: ModelProviderCodexGatewayPing;
  /** The identifier format every row this module writes is minted in. */
  ids: ModelProviderIdFactory;
  /** The OAuth exchange a stored Codex token is refreshed through. */
  codexTokenRefresher: CodexTokenRefresher;
  /** The fixed windows a connection test is metered in. */
  connectionRateLimiter: ModelProviderConnectionRateLimiter;
  /**
   * The outbound credential probe, behind whatever egress fence the process
   * composed. A technical port: the network is the deployment's, the decision
   * about who may reach it is this application's.
   */
  credentialProbe: ModelProviderCredentialProbe;
  /**
   * The Codex device flow, named for the two answers this module asks for rather than the
   * class that gives them — the outbound `fetch` and the issuer are the deployment's, and
   * outside production the issuer is overridable.
   */
  codexAccounts: CodexDeviceIssuer;
  /** Trace's span reads, for the cost-rule preview. */
  spans: ModelCostPreviewSpanReader;
  /** The spend ledger platform calls write their usage to; absent writes nothing (ADR-193). */
  spend?: ModelProviderSpend;
  /** Asks a provider which models it serves; absent, pickers offer the whole catalogue. */
  modelList?: ModelProviderModelList;
}

/** The identifier format this deployment mints a provider, default or cost in. */
interface ModelProviderIdFactory {
  generate(input: Readonly<{ type: ModelProviderIdType }>): string;
}

type ModelProviderSetup = FeatureSetup<
  typeof ModelProviderModule.dependencies,
  ModelProviderServerConfig,
  ModelProviderRepositories,
  ModelProviderChannels
>;

/**
 * What `create` composes the infrastructure over, derived from the contract's
 * own config slice rather than declared as a second schema.
 */
type ModelProviderBuildConfig = Readonly<{
  egress: Readonly<{ blockLocal: boolean; allowedHosts: string[]; verifyTls: boolean }>;
  /** Where a resolved model is executed, fully formed: nlpgo's `/go/proxy/v1`. */
  executionProxyBaseUrl: string;
  /** Sent as X-LangWatch-NLP-Secret, which nlpgo requires on every `/go/*` route. */
  nlpInternalSecret: string | undefined;
  /** The install-wide value a provider row falls back to for each field it left empty. */
  environment: Readonly<Record<string, string | undefined>>;
  /** Per provider, the API root the credential probe uses in place of the vendor's own. */
  probeBaseUrls: Readonly<Record<string, string | undefined>>;
  /** Where Codex device sign-in and refresh are reached; absent is OpenAI's own issuer. */
  codexOAuthIssuer: string | undefined;
  /** Hosted-deployment flag. OUT OF SCOPE (config-schema-nuke-batch-c handoff): hardcoded false. */
  isSaas: boolean;
}>;

/**
 * The two roles a Codex account is licensed for: Langy's own, and the Fast
 * tier. The Default role — playground, evaluators, workflows — is deliberately
 * untouched, because those are not coding surfaces.
 */
const CODEX_CODING_ROLES = ["LANGY", "FAST"] as const;

const platformChainLogger = createLogger("langwatch:model-provider:platform-chain");

export class ModelProviderModule implements ModelProviderApi {
  static readonly contract = ModelProviderApi;
  static readonly dependencies = {
    projects: ProjectApi,
    organizations: OrganizationApi,
    permissions: AuthzApi,
    dataPrivacy: DataPrivacyApi,
    managed: ManagedProviderApi,
    secrets: SecretApi,
    featureFlags: FeatureFlagApi,
    /** The requesting key a new provider's person is read from (ADR-210). */
    apiKeys: ApiKeyApi,
    /** The starter's confirmed email a Codex approval must match (ADR-002). */
    users: UserApi,
    /** Whether the install has email at all, which decides that confirmation (ADR-220). */
    notifications: NotificationService,
  };
  static readonly config = modelProviderConfig;
  /**
   * The platform's own provider credentials, keyed by registry provider. Every
   * one is optional: a deployment holding none dispatches on customer
   * credentials alone, which is what a self-hosted install does.
   */
  static readonly platformCredentials = {
    openai: openAiApiKey,
    openai_codex: Secret.load("CODEX_ACCESS_TOKEN", { optional: true }),
    anthropic: anthropicApiKey,
    gemini: geminiApiKey,
    google_agent_platform: Secret.load("GOOGLE_AGENT_PLATFORM_API_KEY", { optional: true }),
    azure: Secret.load("AZURE_OPENAI_API_KEY", { optional: true }),
    bedrock: Secret.load("AWS_ACCESS_KEY_ID", { optional: true }),
    deepseek: Secret.load("DEEPSEEK_API_KEY", { optional: true }),
    xai: Secret.load("XAI_API_KEY", { optional: true }),
    cerebras: Secret.load("CEREBRAS_API_KEY", { optional: true }),
    groq: Secret.load("GROQ_API_KEY", { optional: true }),
    voyage: Secret.load("VOYAGE_API_KEY", { optional: true }),
    elevenlabs: Secret.load("ELEVENLABS_API_KEY", { optional: true }),
    custom: Secret.load("CUSTOM_API_KEY", { optional: true }),
  } as const;
  /** What the module's own operations spend, never a platform provider credential. */
  static readonly operationalSecrets = {
    openRouter: Secret.load("OPENROUTER_API_KEY", { optional: true }),
    /** Doubleword's platform key, which reads its model list and prices for the catalog sync. */
    doublewordCatalog: Secret.load("DOUBLEWORD_API_KEY", { optional: true }),
    /** The engine hop's shared credential: the same handle the process owner holds. */
    nlpInternal: nlpInternalSecret,
    /** The key pepper and its fallbacks, which key the staff key fingerprint. */
    opsFingerprintKey: apiKeyPepper,
    opsFingerprintKeyFallback: credentialsSecret,
    opsFingerprintKeyLastFallback: sessionSecret,
    /** Signs the private endpoint bindings sent to nlpgo (ADR-203); nlpgo holds the public half. */
    privateEndpointsSigning: Secret.load("LANGWATCH_PRIVATE_ENDPOINTS_SIGNING_KEY", {
      optional: true,
    }),
  } as const;
  static readonly secrets = {
    ...ModelProviderModule.platformCredentials,
    ...ModelProviderModule.operationalSecrets,
  } as const;

  static async create(setup: ModelProviderSetup): Promise<ModelProviderModule> {
    const platformChain = await ModelProviderModule.resolvePlatformChain(setup);
    const opsFingerprintKey = await intoKeyPepper(setup.secrets, (pepper) =>
      pepper === void 0 ? void 0 : opsFingerprintKeyOf(pepper),
    );
    return setup.secrets.into(ModelProviderModule.secrets.nlpInternal, (nlpInternalSecret) =>
      setup.secrets.into(
        ModelProviderModule.secrets.privateEndpointsSigning,
        (privateEndpointsSigningKey) =>
          ModelProviderModule.withPlatformChain(setup, {
            platformChain,
            nlpInternalSecret,
            privateEndpointsSigningKey,
            environment: { ...setup.config.providerFallbacks },
            opsFingerprintKey,
          }),
      ),
    );
  }

  /**
   * One credential at a time, each closed over by the chain that carries it:
   * the collaborator escapes the resolver, the value never does (ADR-132 §6).
   */
  private static async resolvePlatformChain({
    secrets,
    config,
  }: Pick<ModelProviderSetup, "secrets" | "config">): Promise<PlatformProviderChainService> {
    let chain = PlatformProviderChainService.create({
      residency: config.modelDataResidency,
      bedrockRegion: config.providerFallbacks.AWS_REGION_NAME,
      vertexLocation: config.providerFallbacks.VERTEXAI_LOCATION,
      vertexProject: config.providerFallbacks.VERTEXAI_PROJECT,
      openAiBaseUrl: config.providerFallbacks.OPENAI_BASE_URL,
      azureOpenAiEndpoint: config.providerFallbacks.AZURE_OPENAI_ENDPOINT,
    });
    for (const [provider, handle] of Object.entries(ModelProviderModule.platformCredentials)) {
      chain = await secrets.into(handle, (credential) => chain.with(provider, credential));
    }
    const dropped = chain.dropped();
    if (dropped.length > 0) {
      platformChainLogger.warn(
        { residency: config.modelDataResidency, dropped },
        "Platform providers left out of the chain by MODEL_DATA_RESIDENCY",
      );
    }

    return chain;
  }

  private static withPlatformChain(
    { repositories, channels, dependencies, config }: ModelProviderSetup,
    {
      platformChain,
      nlpInternalSecret,
      privateEndpointsSigningKey,
      environment,
      opsFingerprintKey,
    }: {
      platformChain: PlatformProviderChainService;
      nlpInternalSecret: string | undefined;
      privateEndpointsSigningKey: string | undefined;
      environment: Readonly<Record<string, string | undefined>>;
      opsFingerprintKey: Buffer | undefined;
    },
  ): ModelProviderModule {
    const executionProxyBaseUrl = executionProxyBaseUrlOf(config);
    const buildConfig: ModelProviderBuildConfig = {
      egress: {
        blockLocal: config.blockLocalHttpCalls,
        allowedHosts: config.allowedProxyHosts,
        verifyTls: true,
      },
      executionProxyBaseUrl,
      nlpInternalSecret,
      environment,
      probeBaseUrls: config.probeBaseUrls,
      codexOAuthIssuer: config.codexOAuthIssuer,
      isSaas: false,
    };
    const infrastructure = ModelProviderModule.#composeInfrastructure({
      repositories,
      channels,
      config: buildConfig,
      dependencies,
    });
    return new ModelProviderModule({
      repositories,
      dependencies,
      infrastructure,
      executionProxyBaseUrl,
      nlpInternalSecret,
      privateEndpointsSigningKey,
      platformChain,
      environment,
      allowAmbientBedrockCredentials: config.allowAmbientBedrockCredentials,
      opsFingerprintKey,
    });
  }

  /** The collaborators `create` builds over this deployment's config, peers and registry. */
  static #composeInfrastructure({
    repositories,
    channels,
    config,
    dependencies,
  }: {
    repositories: ModelProviderRepositories;
    channels: ModelProviderChannels;
    config: ModelProviderBuildConfig;
    dependencies: Pick<ModelProviderSetup["dependencies"], "projects" | "managed">;
  }): ModelProviderInfrastructure {
    // The catalogue's probe and `credentialProbe` are one behaviour behind the fence: one instance.
    const egress = SsrfModelProviderEgressService.create({ policy: config.egress });
    const probe = HttpModelProviderCredentialProbeService.create({
      egress,
      environment: config.environment,
      deployedBaseUrls: config.probeBaseUrls,
    });

    return {
      catalog: RegistryModelProviderCatalogService.create({
        managed: ManagedModelProviderGatewayService.create({
          managed: dependencies.managed,
          projects: dependencies.projects,
        }),
        probe,
        systemProviderEnvironment: config.environment,
        isSaas: config.isSaas,
      }),
      translation: VercelAiModelTranslationService.create({
        projects: dependencies.projects,
        executionProxyBaseUrl: config.executionProxyBaseUrl,
        nlpInternalSecret: config.nlpInternalSecret,
      }),
      connectionPing: channels.connectionPing,
      codexGatewayPing: channels.codexGatewayPing,
      ids: PrefixedModelProviderIdService.create(),
      codexTokenRefresher: CodexOAuthModelProviderTokenRefresherService.create({
        issuer: config.codexOAuthIssuer,
      }),
      connectionRateLimiter: WindowedModelProviderConnectionRateLimiterService.create({
        limiter: repositories.rateLimits,
      }),
      credentialProbe: probe,
      codexAccounts: CodexAccountService.create({ issuer: config.codexOAuthIssuer }),
      spans: channels.spans,
      spend: channels.spend,
      modelList: HttpModelProviderModelListService.create({
        egress,
        deployedBaseUrls: config.probeBaseUrls,
      }),
    };
  }

  /**
   * Bypasses the config-driven build above for a suite that already decided every answer a
   * deployment would have supplied — no Redis, no secret resolver, no real egress. Production
   * never calls this; only `create` does.
   */
  static createForTesting(setup: {
    repositories: ModelProviderRepositories;
    dependencies: ModelProviderSetup["dependencies"];
    infrastructure: ModelProviderInfrastructure;
    executionProxyBaseUrl?: string;
    platformChain?: PlatformProviderChainService;
    privateEndpointsSigningKey?: string;
  }): ModelProviderModule {
    return new ModelProviderModule({
      repositories: setup.repositories,
      dependencies: setup.dependencies,
      infrastructure: setup.infrastructure,
      executionProxyBaseUrl: setup.executionProxyBaseUrl ?? UNCONFIGURED_EXECUTION_PROXY,
      nlpInternalSecret: void 0,
      privateEndpointsSigningKey: setup.privateEndpointsSigningKey,
      platformChain: setup.platformChain ?? PlatformProviderChainService.create(),
      environment: {},
      allowAmbientBedrockCredentials: false,
      opsFingerprintKey: void 0,
    });
  }

  /** The registry's ceilings, read from the catalogue this package ships. */
  readonly #limits = ModelLimitsService.create();
  /** The cost-rule preview, over the request's own span reader. */
  readonly #costPreview = ModelCostPreviewService.create({
    regexSafety: ModelCostRegexSafetyService.create(),
  });
  /**
   * The provider-failure policy one model call is wrapped in: the customer
   * reads this application's typed cause, and the provider's own words go to
   * the log, where internals belong.
   */
  readonly #aiCallFailures = AiCallFailureService.create();

  /** The read, write, defaults and cost lifecycles, over the chosen backend. */
  readonly #modelProviders: ModelProviderGateway;
  readonly #credentialProbe: ModelProviderCredentialProbe;
  readonly #servedModels: ModelProviderServedModelsService | undefined;
  readonly #providerRows: ModelProviderRepositories["providers"];
  readonly #codexSignIn: CodexDeviceSignInService;
  readonly #spans: ModelCostPreviewSpanReader;
  /**
   * The per-scope write check the provider commands already run, held here so
   * the credential probe is held to the same standing. Nothing downstream
   * re-authorizes a probe: it leaves for the vendor with the caller's keys.
   */
  readonly #providerAuthorization: ModelProviderWriteAuthorizationService;
  readonly #dataPrivacy: DataPrivacyApi;
  /** The Vertex row joins on each chain read, so its residency drop is warned on the first. */
  #vertexDropWarned = false;
  readonly #playground: ModelProviderPlaygroundService;
  readonly #evaluatorModelEnv: ModelProviderEvaluatorModelEnvService;
  readonly #langevalsExecution: ModelProviderLangevalsExecutionService;
  readonly #structuredGeneration: ModelProviderStructuredGenerationService;
  readonly #judgeStructured: ModelProviderJudgeStructuredService;
  readonly #judgeWithTools: ModelProviderJudgeWithToolsService;
  readonly #textGeneration: ModelProviderTextGenerationService;
  readonly #embedding: ModelProviderEmbeddingService;
  /** Staff investigation reads of the organization's provider rows (ADR-202). */
  readonly #opsFacts: ModelProviderOpsFactsService;
  /** Retries a platform call's usage the ledger did not take on the call's own write (ADR-193). */
  readonly #platformSpend: ModelProviderPlatformSpendPipeline;
  /** The calls' hand-off of that usage, bound to the pipeline's sender at registration. */
  readonly #platformSpendHandOff = ModelProviderPlatformSpendHandOffService.create();
  /** Private endpoints and hostname bindings, and the bindings every model call carries. */
  readonly #privateEndpoints: PrivateModelEndpointService;

  private readonly platformChain: PlatformProviderChainService;

  private constructor({
    repositories,
    dependencies,
    infrastructure,
    executionProxyBaseUrl,
    nlpInternalSecret,
    privateEndpointsSigningKey,
    platformChain,
    environment,
    allowAmbientBedrockCredentials,
    opsFingerprintKey,
  }: {
    repositories: ModelProviderRepositories;
    dependencies: ModelProviderSetup["dependencies"];
    infrastructure: ModelProviderInfrastructure;
    executionProxyBaseUrl: string;
    nlpInternalSecret: string | undefined;
    privateEndpointsSigningKey: string | undefined;
    platformChain: PlatformProviderChainService;
    environment: Readonly<Record<string, string | undefined>>;
    allowAmbientBedrockCredentials: boolean;
    opsFingerprintKey: Buffer | undefined;
  }) {
    this.platformChain = platformChain;
    this.#opsFacts = ModelProviderOpsFactsService.create({
      repository: repositories.providers,
      fingerprintKey: opsFingerprintKey,
    });
    this.#dataPrivacy = dependencies.dataPrivacy;
    this.#privateEndpoints = PrivateModelEndpointService.create({
      repository: repositories.privateEndpoints,
      ids: infrastructure.ids,
      projects: dependencies.projects,
      signingKey: privateEndpointsSigningKey,
    });
    this.#modelProviders = ModelProviderGateway.create({
      repository: repositories.providers,
      defaults: repositories.defaults,
      costs: repositories.costs,
      projects: dependencies.projects,
      organizations: dependencies.organizations,
      authorization: dependencies.permissions,
      apiKeys: dependencies.apiKeys,
      credentialPolicy: ModelProviderKeysService.create({ allowAmbientBedrockCredentials }),
      allowAmbientBedrockCredentials,
      catalog: infrastructure.catalog,
      translation: infrastructure.translation,
      connectionPing: infrastructure.connectionPing,
      codexGatewayPing: infrastructure.codexGatewayPing,
      secrets: dependencies.secrets,
      ids: infrastructure.ids,
      codexTokenRefresher: infrastructure.codexTokenRefresher,
      connectionRateLimiter: infrastructure.connectionRateLimiter,
      modelImport: infrastructure.modelList
        ? ModelProviderModelImportService.create({
            modelList: infrastructure.modelList,
            connectionRateLimiter: infrastructure.connectionRateLimiter,
          })
        : undefined,
      privateEndpoints: this.#privateEndpoints,
      isOwnDecisionModelAllowed: ({ organizationId }) =>
        dependencies.featureFlags.isEnabled("release_instant_evals_own_decision_model", {
          kind: "organization",
          organizationId,
        }),
      // Off by default on a self-hosted install; a run there is refused whatever the flag says.
      isJudgePreviewAllowed: ({ organizationId }) =>
        dependencies.featureFlags.isEnabled("release_langwatch_judge_preview", {
          kind: "organization",
          organizationId,
        }),
    });
    this.#providerAuthorization = ModelProviderWriteAuthorizationService.create(
      ModelProviderAuthorizationService.create(dependencies.permissions),
    );
    this.#credentialProbe = infrastructure.credentialProbe;
    this.#providerRows = repositories.providers;
    this.#servedModels = infrastructure.modelList
      ? ModelProviderServedModelsService.create({
          modelList: infrastructure.modelList,
          listings: repositories.servedModels,
        })
      : undefined;
    this.#codexSignIn = CodexDeviceSignInService.create({
      issuer: infrastructure.codexAccounts,
      signIns: repositories.codexSignIns,
      limiter: repositories.rateLimits,
      users: dependencies.users,
      notifications: dependencies.notifications,
    });
    this.#spans = infrastructure.spans;
    this.#langevalsExecution = ModelProviderLangevalsExecutionService.create({
      modelProviders: this,
      privateEndpoints: this.#privateEndpoints,
      executionProxyBaseUrl,
      nlpInternalSecret,
    });
    // The same install-wide fallback map `ModelProviderBuildConfig.environment` carries.
    this.#evaluatorModelEnv = ModelProviderEvaluatorModelEnvService.create({
      modelProviders: this,
      environment,
    });
    const metering = ModelProviderUsageMeteringService.create({
      spend: infrastructure.spend,
      handOff: this.#platformSpendHandOff,
    });
    this.#platformSpend = buildModelProviderPlatformSpendPipeline({ ledger: metering });
    this.#playground = ModelProviderPlaygroundService.create({
      modelProviders: this,
      projects: dependencies.projects,
      executionProxyBaseUrl,
      nlpInternalSecret,
      metering,
      privateEndpoints: this.#privateEndpoints,
    });
    const execution = ModelProviderExecutionHandleService.create({
      modelProviders: this.#modelProviders,
      projects: dependencies.projects,
      executionProxyBaseUrl,
      nlpInternalSecret,
      metering,
      privateEndpoints: this.#privateEndpoints,
    });
    this.#structuredGeneration = ModelProviderStructuredGenerationService.create({
      execution,
    });
    this.#textGeneration = ModelProviderTextGenerationService.create({
      execution,
      aiCallFailures: this.#aiCallFailures,
    });
    const isNlpServiceMissing = executionProxyBaseUrl === UNCONFIGURED_EXECUTION_PROXY;
    this.#embedding = ModelProviderEmbeddingService.create({
      execution,
      aiCallFailures: this.#aiCallFailures,
      costRules: this.#modelProviders,
      metering,
      isNlpServiceMissing,
    });
    const judging = {
      execution,
      aiCallFailures: this.#aiCallFailures,
      costRules: this.#modelProviders,
      isNlpServiceMissing,
    };
    this.#judgeStructured = ModelProviderJudgeStructuredService.create(judging);
    this.#judgeWithTools = ModelProviderJudgeWithToolsService.create(judging);
  }

  /** The platform-spend retry pipeline this module registers, built once in the constructor. */
  platformSpendPipeline(): ModelProviderPlatformSpendPipeline {
    return this.#platformSpend;
  }

  /** Binds the platform-spend pipeline's sender to the calls' hand-off. */
  connectPlatformSpendCommands(
    commands: EventingCommands<ModelProviderPlatformSpendPipeline>,
  ): void {
    this.#platformSpendHandOff.connect(commands);
  }

  // ── providers ──────────────────────────────────────────────────────────────

  /** The project's providers, narrowest scope per provider key, keys masked. */
  getForProject(
    input: ModelProviderListProjectInput & { provider?: string },
  ): Promise<Record<string, ModelProviderSummary>> {
    return this.#modelProviders.getForProject(input);
  }

  findProviderForProject(input: {
    projectId: string;
    provider: string;
  }): Promise<ModelProvider | null> {
    return this.#modelProviders.findProviderForProject(input);
  }

  findRowServingModel(input: {
    projectId: string;
    provider: string;
    model: string;
  }): Promise<ModelProvider | null> {
    return this.#modelProviders.findRowServingModel(input);
  }

  getExecutionProviders(
    input: ModelProviderListProjectInput,
  ): Promise<Record<string, ModelProviderExecution>> {
    return this.#modelProviders.getExecutionProviders(input);
  }

  prepareExecution(
    input: ModelProviderExecutionPrepareInput,
  ): Promise<ModelProviderExecutionParameters> {
    return this.#modelProviders.prepareExecution(input);
  }

  prepareLangevalsExecution(
    input: ModelProviderExecutionPrepareInput,
  ): Promise<LangevalsModelCall> {
    return this.#langevalsExecution.prepare(input);
  }

  prepareEvaluatorModelEnv(
    input: ModelProviderEvaluatorModelEnvInput,
  ): Promise<ModelProviderEvaluatorModelEnv> {
    return this.#evaluatorModelEnv.prepare(input);
  }

  assertEvaluatorModelEnabled(input: {
    projectId: string;
    model: string;
    providers?: Readonly<Record<string, ModelProviderExecution>>;
  }): Promise<void> {
    return this.#evaluatorModelEnv.assertEnabled(input);
  }

  generateStructured(input: ModelProviderStructuredGenerationInput): Promise<unknown> {
    return this.#structuredGeneration.generate(input);
  }

  generateText(input: ModelProviderTextGenerationInput): Promise<{ text: string }> {
    return this.#textGeneration.generate(input);
  }

  embedTexts(input: ModelProviderEmbeddingInput): Promise<ModelProviderEmbeddingResult> {
    return this.#embedding.embed(input);
  }

  judgeStructured<Schema extends z.ZodType>(
    input: ModelProviderJudgeStructuredInput<Schema>,
  ): Promise<ModelProviderJudgeStructuredResult<z.infer<Schema>>> {
    return this.#judgeStructured.judge(input);
  }

  judgeWithTools<Schema extends z.ZodType>(
    input: ModelProviderJudgeWithToolsInput<Schema>,
  ): Promise<ModelProviderJudgeWithToolsResult<z.infer<Schema>>> {
    return this.#judgeWithTools.judge(input);
  }

  runPlaygroundCompletion(
    input: ModelProviderPlaygroundRequest,
  ): Promise<ModelProviderPlaygroundCompletion> {
    return this.#playground.execute(input);
  }

  /** Every stored provider row the project can see, keys masked. */
  listForProject(input: ModelProviderListProjectInput): Promise<ModelProviderSummary[]> {
    return this.#modelProviders.listForProject(input);
  }

  /** Every saved row in the project's scope chain, unfiltered, keys masked. */
  findAllAccessibleForProject(
    input: ModelProviderListProjectInput,
  ): Promise<ModelProviderSummary[]> {
    return this.#modelProviders.findAllAccessibleForProject(input);
  }

  /** Every provider attached anywhere inside the organization, keys masked. */
  listForOrganization(input: ModelProviderListOrganizationInput): Promise<ModelProviderSummary[]> {
    return this.#modelProviders.listForOrganization(input);
  }

  /** `listForProject`, each row carrying the ids its provider's own model list answers with. */
  async listForProjectWithServedModels(
    input: ModelProviderListProjectInput,
  ): Promise<ModelProviderWithServedModels[]> {
    const [providers, served] = await Promise.all([
      this.listForProject(input),
      this.#servedModelsForProject(input),
    ]);
    return providers.map((provider) => ({
      ...provider,
      servedModels: served[provider.provider] ?? null,
    }));
  }

  /** Per provider key the project runs on, its list's ids; absent when not asked or no answer. */
  async #servedModelsForProject(
    input: ModelProviderListProjectInput,
  ): Promise<Record<string, string[]>> {
    if (!this.#servedModels) return {};
    const providers = await this.getExecutionProviders(input);
    const privateEndpoints = await this.#privateEndpoints.bindingsForProject({
      projectId: input.projectId,
    });
    return this.#servedModels.getServedModels(
      Object.values(providers).flatMap((provider) =>
        provider.enabled && provider.customKeys
          ? [{ provider: provider.provider, customKeys: provider.customKeys, privateEndpoints }]
          : [],
      ),
    );
  }

  /** Stores or replaces a provider row, attributed to the caller. */
  async upsert(
    input: ModelProviderWriteRequest,
    by: ModelProviderCaller,
  ): Promise<ModelProviderSave> {
    const saved = await this.#modelProviders.upsert({ ...input, actorId: by.id });
    this.#refreshServedModels(saved);
    return saved;
  }

  /** Asks the saved provider's model list again in the background; a failure keeps what is held. */
  #refreshServedModels(saved: ModelProvider): void {
    const servedModels = this.#servedModels;
    if (!servedModels || !saved.enabled) return;
    const { organizationId } = saved;
    void Promise.all([
      this.#providerRows.getById({ id: saved.id, organizationId }),
      this.#privateEndpoints.bindingsForOrganization({ organizationId }),
    ])
      .then(([row, privateEndpoints]) =>
        row.customKeys
          ? servedModels.refresh({
              provider: row.provider,
              customKeys: row.customKeys,
              privateEndpoints,
            })
          : undefined,
      )
      .catch(() => undefined);
  }

  /**
   * A key's own write. The door already held the key to `project:update` on its project, or to
   * `organization:manage` when none is named; only a personal project's owner rule is asked below.
   * The provider string names that scope's own row.
   */
  async upsertUnattributed(
    input: ModelProviderWriteRequest & { requestedBy: ModelProviderRequester },
  ): Promise<ModelProviderSave> {
    const saved = await this.#modelProviders.upsertByProviderKey(input);
    this.#refreshServedModels(saved);
    return saved;
  }

  /** A key's new row, asked of the key at every scope it names; no stored row is written over. */
  async createUnattributed(input: ModelProviderCreateRequest): Promise<ModelProviderSave> {
    const saved = await this.#modelProviders.createForKey(input);
    this.#refreshServedModels(saved);
    return saved;
  }

  /** Removes a provider row, attributed to the caller. */
  delete(input: ModelProviderDeleteRequest, by: ModelProviderCaller): Promise<void> {
    return this.#modelProviders.delete({ ...input, actorId: by.id });
  }

  /** Probes a credential that is already stored, attributed to the caller. */
  testConnection(
    input: ModelProviderTestConnectionRequest,
    by: ModelProviderCaller,
  ): Promise<ModelProviderCredentialVerdict> {
    return this.#modelProviders.testConnection({ ...input, actorId: by.id });
  }

  /**
   * Probes a credential the caller has just typed. The standing check runs
   * FIRST and is the whole gate: past it the keys leave this process for the
   * vendor, and nothing downstream asks again.
   */
  async validateApiKey(
    input: ModelProviderCredentialProbeRequest,
    by: ModelProviderCaller,
  ): Promise<ModelProviderCredentialVerdict> {
    const scope = probedTenantScope(input);
    await this.#providerAuthorization.assertCanWrite(by.id, [scope]);

    return this.#credentialProbe.probe({
      provider: input.provider,
      customKeys: input.customKeys,
      model: input.model,
      privateEndpoints:
        scope.scopeType === "PROJECT"
          ? await this.#privateEndpoints.bindingsForProject({ projectId: scope.scopeId })
          : await this.#privateEndpoints.bindingsForOrganization({ organizationId: scope.scopeId }),
    });
  }

  /** Probes the stored (or environment-fed) credential against a base URL. */
  async validateStoredKey(
    input: ModelProviderStoredCredentialProbeRequest,
    by: ModelProviderCaller,
  ): Promise<ModelProviderCredentialVerdict> {
    await this.#assertChoosesModels({ projectId: input.projectId, by });

    return this.#credentialProbe.probeStored({
      projectId: input.projectId,
      provider: input.provider,
      customBaseUrl: input.customBaseUrl,
      modelProviders: this.#modelProviders,
      privateEndpoints: await this.#privateEndpoints.bindingsForProject({
        projectId: input.projectId,
      }),
    });
  }

  /** For routes whose door checked the permission: a personal project's owner alone (ADR-272). */
  #assertChoosesModels({
    projectId,
    by,
  }: {
    projectId: string;
    by: ModelProviderCaller;
  }): Promise<void> {
    return this.#providerAuthorization.assertPassesOwnerOnlyRule({ type: "user", id: by.id }, [
      { scopeType: "PROJECT", scopeId: projectId },
    ]);
  }

  /** Codex step 1: the project's one live device code, bound to its starter (ADR-002). */
  async startCodexDeviceSignIn(
    input: Readonly<{ projectId: string }>,
    by: ModelProviderCaller,
  ): Promise<ModelProviderCodexDeviceSignIn> {
    await this.#assertChoosesModels({ projectId: input.projectId, by });

    return this.#codexSignIn.start({ projectId: input.projectId, userId: by.id });
  }

  async completeCodexDeviceSignIn(
    input: ModelProviderCodexSignInCompletionInput,
    by: ModelProviderCaller,
  ): Promise<ModelProviderCodexSignInCompletion> {
    await this.#assertChoosesModels({ projectId: input.projectId, by });
    const poll = await this.#codexSignIn.poll({
      projectId: input.projectId,
      userId: by.id,
      deviceAuthId: input.deviceAuthId,
      userCode: input.userCode,
      store: (keys) =>
        this.upsert(
          {
            id: input.modelProviderId,
            projectId: input.projectId,
            provider: "openai_codex",
            enabled: true,
            customKeys: keys,
            scopes: input.scopes,
          },
          by,
        ),
    });

    if (poll.status === "pending") return { status: "pending" };
    const saved = poll.stored;

    if (input.setAsCodingDefaults) {
      await this.applyCodexCodingDefaults({ scopes: input.scopes }, by);
    }

    return {
      status: "complete",
      providerId: saved.id,
      email: poll.keys.CODEX_EMAIL,
      plan: poll.keys.CODEX_PLAN,
    };
  }

  /** Whether LangWatch itself supplies this provider's credentials. */
  isManagedProvider(input: Readonly<{ organizationId: string; provider: string }>): boolean {
    return this.#modelProviders.isManagedProvider(input);
  }

  // ── the Codex account ──────────────────────────────────────────────────────

  /** The connected Codex account for a project. Never a token, never an email. */
  getCodexStatus(input: ModelProviderCodexStatusInput): Promise<ModelProviderCodexStatus> {
    return this.#modelProviders.getCodexStatus(input);
  }

  refreshCodexForGateway(
    input: ModelProviderCodexGatewayRefreshInput,
  ): Promise<ModelProviderCodexGatewayRefresh> {
    return this.#modelProviders.refreshCodexForGateway(input);
  }

  /**
   * Points the coding-assistant roles at the Codex model, at the widest scope picked.
   * Shared by the sign-in poll and the "yes please" dialog so both agree on the roles.
   */
  async applyCodexCodingDefaults(
    input: Readonly<{ scopes: readonly ModelDefaultScope[] }>,
    by: ModelProviderCaller,
  ): Promise<void> {
    // One scope is the norm — the sign-in surfaces pick the widest manageable
    // one — so this is scopes[0] in practice.
    const scope = input.scopes[0];
    if (!scope) return;
    for (const role of CODEX_CODING_ROLES) {
      await this.setDefault({ scope, key: role, model: CODEX_DEFAULT_MODEL }, by);
    }
  }

  /**
   * The providers this deployment holds its own keys for, in dispatch order.
   * Empty where it holds none, which is a self-hosted install's answer.
   */
  countEnabledInScopes(input: {
    scopes: readonly { scopeType: "ORGANIZATION" | "TEAM" | "PROJECT"; scopeId: string }[];
  }): Promise<number> {
    return this.#modelProviders.countEnabledInScopes(input);
  }

  countInOrganization(input: {
    organizationId: string;
    modelProviderIds: readonly string[];
  }): Promise<number> {
    return this.#modelProviders.countInOrganization(input);
  }

  findEnabledProviderKeysInScopes(input: {
    scopes: readonly { scopeType: "ORGANIZATION" | "TEAM" | "PROJECT"; scopeId: string }[];
  }): Promise<string[]> {
    return this.#modelProviders.findEnabledProviderKeysInScopes(input);
  }

  countUsage(input: { organizationIds: readonly string[] }): Promise<ModelProviderUsageCount> {
    return this.#modelProviders.countUsage(input);
  }

  countDefaultsByModel(input: { models: readonly string[] }): Promise<ModelDefaultModelCount[]> {
    return this.#modelProviders.countDefaultsByModel(input);
  }

  findOpsFactsForOrganization(input: { organizationId: string }): Promise<ModelProviderOpsFacts[]> {
    return this.#opsFacts.findForOrganization(input);
  }

  getCustomKeys(input: { modelProviderId: string }): Promise<ModelProviderCustomKeys> {
    return this.#modelProviders.getCustomKeys(input);
  }

  getGatewayCustomKeys(input: { modelProviderId: string }): Promise<ModelProviderCustomKeys> {
    return this.#modelProviders.getGatewayCustomKeys(input);
  }

  getGatewayKeysEpoch(input: { organizationId: string }): string {
    return this.#modelProviders.getGatewayKeysEpoch(input);
  }

  async platformProviderChain(): Promise<PlatformProviderEntry[]> {
    const withVertex = this.#dataPrivacy.intoGoogleApplicationCredentials((credential) =>
      this.platformChain.with("vertex_ai", credential),
    );
    if (!this.#vertexDropWarned) {
      this.#vertexDropWarned = true;
      const vertex = withVertex.dropped().filter((drop) => drop.provider === "vertex_ai");
      if (vertex.length > 0) {
        platformChainLogger.warn(
          { dropped: vertex },
          "Platform providers left out of the chain by MODEL_DATA_RESIDENCY",
        );
      }
    }
    return withVertex.chain();
  }

  // ── private model endpoints (ADR-203) ──────────────────────────────────────

  privateEndpointBindingsForOrganization(input: {
    organizationId: string;
  }): Promise<PrivateEndpointBindingWire[]> {
    return this.#privateEndpoints.bindingsForOrganization(input);
  }

  privateEndpointBindingsForProject(input: {
    projectId: string;
  }): Promise<PrivateEndpointBindingWire[]> {
    return this.#privateEndpoints.bindingsForProject(input);
  }

  privateEndpointsHeadersForProject(input: {
    projectId: string;
    ttlSeconds?: number | undefined;
  }): Promise<PrivateEndpointsHeaders> {
    return this.#privateEndpoints.headersForProject(input);
  }

  listPrivateEndpointsForOrganization(input: {
    organizationId: string;
  }): Promise<OrganizationPrivateModelEndpoint[]> {
    return this.#privateEndpoints.listForOrganization(input);
  }

  bindPrivateEndpointHostname(
    input: PrivateModelEndpointBindInput,
    by: ModelProviderCaller,
  ): Promise<PrivateModelEndpointBinding> {
    return this.#privateEndpoints.bind({ ...input, actorId: by.id });
  }

  rebindPrivateEndpointHostname(
    input: PrivateModelEndpointRebindInput,
  ): Promise<PrivateModelEndpointBinding> {
    return this.#privateEndpoints.rebind(input);
  }

  unbindPrivateEndpointHostname(input: PrivateModelEndpointUnbindInput): Promise<{ id: string }> {
    return this.#privateEndpoints.unbind(input);
  }

  listPrivateEndpointsForStaff(input: {
    organizationId: string;
  }): Promise<StaffPrivateModelEndpoint[]> {
    return this.#privateEndpoints.listForStaff(input);
  }

  registerPrivateEndpoint(
    input: PrivateModelEndpointRegisterInput,
    by: ModelProviderCaller,
  ): Promise<StaffPrivateModelEndpoint> {
    return this.#privateEndpoints.register({ ...input, actorId: by.id });
  }

  updatePrivateEndpoint(
    input: PrivateModelEndpointUpdateInput,
  ): Promise<StaffPrivateModelEndpoint> {
    return this.#privateEndpoints.update(input);
  }

  removePrivateEndpoint(input: PrivateModelEndpointRemoveInput): Promise<{ id: string }> {
    return this.#privateEndpoints.remove(input);
  }

  // ── default models ─────────────────────────────────────────────────────────

  /** What the cascade resolves for one feature key, or null when nothing is set. */
  findResolvedDefault(input: ModelDefaultResolveInput): Promise<ModelDefaultEffective | null> {
    return this.#modelProviders.findResolvedDefault(input);
  }

  resolveModelForFeature(input: ModelDefaultResolveInput): Promise<ModelProviderResolution> {
    return this.#modelProviders.resolveModelForFeature(input);
  }

  resolveDecisionModel(input: {
    projectId: string;
    model?: string;
  }): Promise<DecisionModelResolution> {
    return this.#modelProviders.resolveDecisionModel(input);
  }

  listDecisionModelsForProject(input: {
    projectId: string;
  }): Promise<readonly DecisionModelChoice[]> {
    return this.#modelProviders.listDecisionModelsForProject(input);
  }

  listDecisionModelsForScopes(input: {
    projectId: string;
    scopes: readonly ModelDefaultScope[];
  }): Promise<readonly BuiltInModel[]> {
    return this.#modelProviders.listDecisionModelsForScopes(input);
  }

  findAlternateModel(input: {
    projectId: string;
    featureKey: string;
    skipFromScope: ModelProviderResolution["scope"];
  }): Promise<ModelProviderAlternateResolution> {
    return this.#modelProviders.findAlternateModel(input);
  }

  /** The Default Models settings page's snapshot, scoped to what the caller may write. */
  getDefaultSnapshot(
    input: ModelDefaultSnapshotRequest,
    by: ModelProviderCaller,
  ): Promise<ModelDefaultSnapshot> {
    return this.#modelProviders.getDefaultSnapshot({ ...input, actorId: by.id });
  }

  /** The same snapshot read as nobody, for a credential that names no person. */
  getDefaultSnapshotUnattributed(
    input: ModelDefaultSnapshotRequest,
  ): Promise<ModelDefaultSnapshot> {
    return this.#modelProviders.getDefaultSnapshot(input);
  }

  /**
   * Assigns one role or feature key at one scope, attributed to the caller. The service takes
   * the caller twice — as the author of the value and as the actor of the write, always the
   * same person — filling both here stops a handler filling one and forgetting the other.
   */
  setDefault(input: ModelDefaultAssignmentRequest, by: ModelProviderCaller): Promise<void> {
    return this.#modelProviders.setDefault({
      ...input,
      authorId: by.id,
      actorId: by.id,
    });
  }

  /** Saves a whole default-models config and its scope attachments. */
  saveDefaultConfig(
    input: ModelDefaultConfigWriteRequest,
    by: ModelProviderCaller,
  ): Promise<ModelDefaultConfig> {
    return this.#modelProviders.saveDefaultConfig({
      ...input,
      authorId: by.id,
      actorId: by.id,
    });
  }

  /** Deletes a default-models config and every scope attachment it holds. */
  deleteDefaultConfig(input: ModelDefaultDeleteRequest, by: ModelProviderCaller): Promise<void> {
    return this.#modelProviders.deleteDefaultConfig({ ...input, actorId: by.id });
  }

  assertApiKeyMayWriteDefaultScopes(input: ModelDefaultApiKeyScopeCheck): Promise<void> {
    return this.#modelProviders.assertApiKeyMayWriteDefaultScopes(input);
  }

  findDefaultConfig(input: { id: string }): Promise<ModelDefaultConfig | null> {
    return this.#modelProviders.findDefaultConfig(input);
  }

  /** What the cascade would hand back for these scopes if they held nothing. */
  getInheritedValues(
    input: Readonly<{
      projectId: string;
      scopes: ModelDefaultScope[];
      excludeConfigId?: string;
    }>,
  ): Promise<ModelDefaultInheritedValues> {
    return this.#modelProviders.getInheritedValues(input);
  }

  // ── model costs ────────────────────────────────────────────────────────────

  /** The project's custom cost rules. */
  listCosts(input: ModelCostListInput): Promise<ModelCost[]> {
    return this.#modelProviders.listCosts(input);
  }

  /** What the model-costs page lists: the stored rules, then the static catalogue. */
  listCostsWithCatalogue(input: ModelCostListInput): Promise<ModelCostListRow[]> {
    return this.#modelProviders.listCostsWithCatalogue(input);
  }

  estimateCost(input: ModelCostEstimateInput): number {
    return this.#modelProviders.estimateCost(input);
  }

  /** Writes one cost rule at a scope the caller may manage, attributed to them. */
  upsertCost(input: ModelCostWriteRequest, by: ModelProviderCaller): Promise<ModelCost> {
    return this.#modelProviders.upsertCost({ ...input, actorId: by.id });
  }

  /** Removes one cost rule, authorized against the STORED row's scope. */
  deleteCost(input: ModelCostDeleteRequest, by: ModelProviderCaller): Promise<void> {
    return this.#modelProviders.deleteCost({ ...input, actorId: by.id });
  }

  /** The registry's ceilings for a model id, or null when it names no such model. */
  findModelLimits(input: { model: string }): ModelLimits | null {
    return this.#limits.pickModelLimits(input.model);
  }

  /**
   * What a cost rule the caller is still typing would match, priced under rates entered so far.
   * Throws without the route's proof, rather than a false "no matching spans".
   */
  previewCostRuleMatchingSpans(
    input: ModelCostPreviewRequest,
    { authorization }: { authorization?: Authorization } = {},
  ): Promise<CostRuleMatchingSpansPreview> {
    if (!authorization) throw new ModelCostPreviewUnavailableError();

    return this.#costPreview.previewCostRuleMatchingSpans({
      spans: this.#spans,
      input,
      authorization,
    });
  }

  // ── translation ────────────────────────────────────────────────────────────

  /**
   * Translates content the caller is already looking at. Wrapped in the provider-failure
   * policy here rather than at a door, so every caller reads the same typed cause and the
   * provider's own words reach the log rather than the browser.
   */
  translate(input: TranslateInput): Promise<TranslateOutput> {
    const feature = findFeatureByKey(TRANSLATE_FEATURE_KEY)[0];

    // A missing registry entry is a build-time mistake, not a customer-actionable
    // cause, so it stays a plain Error and degrades to unknown plus a trace id.
    if (!feature) throw new Error(`${TRANSLATE_FEATURE_KEY} feature is not registered`);

    return this.#aiCallFailures.wrapAiCall(feature, () => this.#modelProviders.translate(input));
  }
}

/**
 * The tenant a probe is authorized against: the project when one is named,
 * the organization otherwise. The wire schema refuses a request naming
 * neither, so reaching here with neither is a wiring mistake, not a caller's.
 */
function probedTenantScope(input: ModelProviderCredentialProbeRequest): ModelDefaultScope {
  if (input.projectId) return { scopeType: "PROJECT", scopeId: input.projectId };

  if (input.organizationId) {
    return { scopeType: "ORGANIZATION", scopeId: input.organizationId };
  }

  throw new ModelProviderAnchorRequiredError("project_or_organization");
}
