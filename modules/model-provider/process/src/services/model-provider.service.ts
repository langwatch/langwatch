import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import { HandledError } from "@langwatch/handled-error";
import {
  ModelProviderCustomKeysMissingError,
  ModelProviderInvalidError,
  translateInputSchema,
  type ModelCost,
  type ModelCostDeleteInput,
  type ModelCostEstimateInput,
  type ModelCostListRow,
  type ModelCostWriteInput,
  type ModelDefaultApiKeyScopeCheck,
  type ModelDefaultAssignmentInput,
  type ModelDefaultConfig,
  type ModelDefaultConfigWriteInput,
  type ModelDefaultDeleteInput,
  type ModelDefaultEffective,
  type ModelDefaultInheritedValues,
  type ModelDefaultResolveInput,
  type ModelDefaultScope,
  type ModelDefaultSnapshot,
  type ModelDefaultSnapshotInput,
  type ModelProvider,
  type ModelProviderCreateRequest,
  type ModelProviderSave,
  type ModelProviderApiKeyValidation,
  type ModelProviderCredentialVerdict,
  type ModelProviderApiKeyValidationInput,
  type ModelProviderCodexGatewayRefresh,
  type ModelProviderCodexStatus,
  type ModelProviderCodexStatusInput,
  type ModelProviderDeleteInput,
  type ModelProviderExecution,
  type ModelProviderAlternateResolution,
  type ModelProviderResolution,
  type ModelProviderExecutionParameters,
  type ModelProviderExecutionPrepareInput,
  type ModelProviderSummary,
  type ModelProviderTestConnectionInput,
  type ModelProviderWriteInput,
  type TranslateInput,
  type TranslateOutput,
  type ModelProviderCustomKeys,
  type ModelDefaultModelCount,
  type ModelProviderUsageCount,
  type BuiltInModel,
  type DecisionModelChoice,
  type DecisionModelResolution,
} from "@langwatch/model-provider-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { SecretApi } from "@langwatch/secret-contract";

import type { ModelProviderCodexGatewayPing } from "../channels/model-provider-codex-gateway-ping.channel.ts";
import type { ModelProviderConnectionPing } from "../channels/model-provider-connection-ping.channel.ts";
import type { CodexTokenRefresher } from "../features/codex/services/codex-oauth-model-provider-token-refresher.service.ts";
import { ModelProviderCodexService } from "../features/codex/services/model-provider-codex.service.ts";
import { ModelProviderConnectionPingService } from "../features/credential-probe/services/model-provider-connection-ping.service.ts";
import type { ModelProviderConnectionRateLimiter } from "../features/credential-probe/services/windowed-model-provider-connection-rate-limiter.service.ts";
import { ModelProviderDefaultsWriteService } from "../features/defaults/services/model-provider-defaults-write.service.ts";
import { ModelProviderDefaultsService } from "../features/defaults/services/model-provider-defaults.service.ts";
import { ModelProviderOnboardingDefaultsService } from "../features/defaults/services/model-provider-onboarding-defaults.service.ts";
import { ModelProviderCostsService } from "../features/model-cost/services/model-provider-costs.service.ts";
import type { PrivateModelEndpointService } from "../features/private-endpoint/services/private-model-endpoint.service.ts";
import type { ModelProviderModelImportService } from "../features/served-models/services/model-provider-model-import.service.ts";
import type { ModelCostRepository } from "../repositories/model-cost.repository.ts";
import type { ModelDefaultRepository } from "../repositories/model-default.repository.ts";
import type { ModelProviderRepository } from "../repositories/model-provider.repository.ts";
import { ModelProviderAuthorizationService } from "./model-provider-authorization.service.ts";
import { ModelProviderCommandService } from "./model-provider-command.service.ts";
import {
  ModelProviderDecisionModelService,
  type OwnDecisionModelGate,
} from "./model-provider-decision-model.service.ts";
import { ModelProviderExecutionService } from "./model-provider-execution.service.ts";
import { ModelProviderGatewayKeysService } from "./model-provider-gateway-keys.service.ts";
import type { ModelProviderCredentialPolicy } from "./model-provider-keys.service.ts";
import { ModelProviderQueryService } from "./model-provider-query.service.ts";
import { ModelProviderResolutionService } from "./model-provider-resolution.service.ts";
import { ModelProviderScopeService } from "./model-provider-scope.service.ts";
import { ModelProviderWriteAuthorizationService } from "./model-provider-write-authorization.service.ts";
import type { ModelProviderIdService } from "./prefixed-model-provider-id.service.ts";
import type { ModelProviderCatalog } from "./registry-model-provider-catalog.service.ts";
import type { ModelTranslation } from "./vercel-ai-model-translation.service.ts";

interface ModelProviderServiceOptions {
  repository: ModelProviderRepository;
  projects: ProjectApi;
  organizations: OrganizationApi;
  credentialPolicy: ModelProviderCredentialPolicy;
  /** Operator opt-in: a keyless Bedrock row signs with the server's own AWS identity. */
  allowAmbientBedrockCredentials?: boolean;
  codexTokenRefresher: CodexTokenRefresher;
  connectionRateLimiter: ModelProviderConnectionRateLimiter;
  defaults: ModelDefaultRepository;
  costs: ModelCostRepository;
  catalog: ModelProviderCatalog;
  authorization: AuthzApi;
  translation: ModelTranslation;
  connectionPing: ModelProviderConnectionPing;
  codexGatewayPing: ModelProviderCodexGatewayPing;
  secrets: Pick<SecretApi, "getValues">;
  ids: ModelProviderIdService;
  /** The own-decision-model flag (ADR-182 decision 4). */
  isOwnDecisionModelAllowed: OwnDecisionModelGate;
  /** The judge preview flag for the organization. */
  isJudgePreviewAllowed: OwnDecisionModelGate;
  /** Imports an OpenAI-compatible provider's listed models on save; absent imports nothing. */
  modelImport?: ModelProviderModelImportService;
  /** The requesting key a new row's person is read from (ADR-210). */
  apiKeys: Pick<ApiKeyApi, "findById">;
  /** Private endpoints and hostname bindings (ADR-203). */
  privateEndpoints: PrivateModelEndpointService;
}

/**
 * The canonical contract delegates coherent read, write, defaults, and costs
 * lifecycles to private collaborators in this feature.
 */
export class ModelProviderService {
  private readonly commands: ModelProviderCommandService;
  private readonly codex: ModelProviderCodexService;
  private readonly costs: ModelProviderCostsService;
  private readonly defaults: ModelProviderDefaultsService;
  private readonly defaultWrites: ModelProviderDefaultsWriteService;
  private readonly decisionModels: ModelProviderDecisionModelService;
  private readonly execution: ModelProviderExecutionService;
  private readonly gatewayKeys: ModelProviderGatewayKeysService;
  private readonly query: ModelProviderQueryService;
  private readonly resolution: ModelProviderResolutionService;
  private readonly writeAuthorization: ModelProviderWriteAuthorizationService;
  private readonly scopes: ModelProviderScopeService;

  private constructor(private readonly options: ModelProviderServiceOptions) {
    const authorization = ModelProviderAuthorizationService.create(options.authorization);
    const writeAuthorization = ModelProviderWriteAuthorizationService.create(authorization);
    this.writeAuthorization = writeAuthorization;
    const scopes = ModelProviderScopeService.create({
      projects: options.projects,
      organizations: options.organizations,
    });
    this.scopes = scopes;
    this.resolution = ModelProviderResolutionService.create({
      defaults: options.defaults,
      catalog: options.catalog,
      scopes,
    });
    this.query = ModelProviderQueryService.create({
      repository: options.repository,
      scopes,
      credentialPolicy: options.credentialPolicy,
      catalog: options.catalog,
    });
    this.execution = ModelProviderExecutionService.create({
      query: this.query,
      catalog: options.catalog,
      allowAmbientBedrockCredentials: options.allowAmbientBedrockCredentials,
    });
    this.gatewayKeys = ModelProviderGatewayKeysService.create({
      repository: options.repository,
      catalog: options.catalog,
    });
    this.commands = ModelProviderCommandService.create({
      repository: options.repository,
      defaults: options.defaults,
      credentialPolicy: options.credentialPolicy,
      catalog: options.catalog,
      connectionRateLimiter: options.connectionRateLimiter,
      connectionPing: this.createConnectionPing(),
      writeAuthorization,
      onboardingDefaults: ModelProviderOnboardingDefaultsService.create({
        defaults: options.defaults,
        ids: options.ids,
        scopes,
      }),
      ids: options.ids,
      scopes,
      modelImport: options.modelImport,
      standing: options.authorization,
      apiKeys: options.apiKeys,
      privateEndpoints: options.privateEndpoints,
    });
    this.costs = ModelProviderCostsService.create({
      costs: options.costs,
      catalog: options.catalog,
      authorization,
      ids: options.ids,
      scopes,
    });
    this.defaults = ModelProviderDefaultsService.create({
      defaults: options.defaults,
      providers: options.repository,
      catalog: options.catalog,
      authorization,
      scopes,
    });
    this.decisionModels = this.createDecisionModels(scopes);
    this.defaultWrites = ModelProviderDefaultsWriteService.create({
      defaults: options.defaults,
      catalog: options.catalog,
      decisionModels: this.decisionModels,
      writeAuthorization,
      ids: options.ids,
      scopes,
    });
    this.codex = ModelProviderCodexService.create({
      repository: options.repository,
      query: this.query,
      tokenRefresher: options.codexTokenRefresher,
    });
  }

  static create(options: ModelProviderServiceOptions): ModelProviderService {
    return new ModelProviderService(options);
  }

  private createDecisionModels(
    scopes: ModelProviderScopeService,
  ): ModelProviderDecisionModelService {
    return ModelProviderDecisionModelService.create({
      resolution: this.resolution,
      scopes,
      findProviderForProject: (input) => this.query.findProviderForProject(input),
      findProviderForScope: (input) => this.query.findProviderForScope(input),
      isOwnModelAllowed: this.options.isOwnDecisionModelAllowed,
      isJudgePreviewAllowed: this.options.isJudgePreviewAllowed,
    });
  }

  private createConnectionPing(): ModelProviderConnectionPingService {
    return ModelProviderConnectionPingService.create({
      channel: this.options.connectionPing,
      codexChannel: this.options.codexGatewayPing,
      secrets: this.options.secrets,
      execution: this.execution,
      privateEndpoints: this.options.privateEndpoints,
    });
  }

  countEnabledInScopes(input: {
    scopes: readonly { scopeType: "ORGANIZATION" | "TEAM" | "PROJECT"; scopeId: string }[];
  }): Promise<number> {
    return this.options.repository.countEnabledInScopes(input);
  }

  async countInOrganization(input: {
    organizationId: string;
    modelProviderIds: readonly string[];
  }): Promise<number> {
    if (input.modelProviderIds.length === 0) return 0;
    return this.options.repository.countInScopes({
      modelProviderIds: input.modelProviderIds,
      scopes: await this.scopes.findOrganizationScopes(input.organizationId),
    });
  }

  findEnabledProviderKeysInScopes(input: {
    scopes: readonly { scopeType: "ORGANIZATION" | "TEAM" | "PROJECT"; scopeId: string }[];
  }): Promise<string[]> {
    return this.options.repository.findEnabledProviderKeysInScopes(input);
  }

  async getCustomKeys(input: { modelProviderId: string }): Promise<ModelProviderCustomKeys> {
    const row = await this.options.repository.getById({ id: input.modelProviderId });
    if (!row.customKeys) throw new ModelProviderCustomKeysMissingError();
    return {
      id: row.id,
      provider: row.provider,
      organizationId: row.organizationId,
      customKeys: row.customKeys,
    };
  }

  /** The keys the AI gateway runs a row with; see ModelProviderGatewayKeysService. */
  getGatewayCustomKeys(input: { modelProviderId: string }): Promise<ModelProviderCustomKeys> {
    return this.gatewayKeys.getCustomKeys(input);
  }

  getGatewayKeysEpoch(input: { organizationId: string }): string {
    return this.gatewayKeys.getEpoch(input);
  }

  countUsage(input: { organizationIds: readonly string[] }): Promise<ModelProviderUsageCount> {
    return this.options.repository.countUsage(input);
  }

  countDefaultsByModel(input: { models: readonly string[] }): Promise<ModelDefaultModelCount[]> {
    return this.options.defaults.countByModel(input);
  }

  estimateCost(input: ModelCostEstimateInput): number {
    return this.costs.estimate(input);
  }

  listForProject(input: { projectId: string }): Promise<ModelProviderSummary[]> {
    return this.query.listForProject(input);
  }

  findAllAccessibleForProject(input: { projectId: string }): Promise<ModelProviderSummary[]> {
    return this.query.findAllAccessibleForProject(input);
  }

  listForOrganization(input: { organizationId: string }): Promise<ModelProviderSummary[]> {
    return this.query.listForOrganization(input);
  }

  getForProject(input: {
    projectId: string;
    provider?: string;
  }): Promise<Record<string, ModelProviderSummary>> {
    return this.query.getForProject(input);
  }

  findProviderForProject(input: {
    projectId: string;
    provider: string;
  }): Promise<ModelProvider | null> {
    return this.query.findProviderForProject(input);
  }

  findRowServingModel(input: {
    projectId: string;
    provider: string;
    model: string;
  }): Promise<ModelProvider | null> {
    return this.query.findRowServingModel(input);
  }

  getExecutionProviders(input: {
    projectId: string;
  }): Promise<Record<string, ModelProviderExecution>> {
    return this.query.getExecutionProviders(input);
  }

  prepareExecution(
    input: ModelProviderExecutionPrepareInput,
  ): Promise<ModelProviderExecutionParameters> {
    return this.execution.prepare(input);
  }

  upsert(input: ModelProviderWriteInput): Promise<ModelProviderSave> {
    return this.commands.upsert(input);
  }

  upsertByProviderKey(input: ModelProviderWriteInput): Promise<ModelProviderSave> {
    return this.commands.upsertByProviderKey(input);
  }

  createForKey(input: ModelProviderCreateRequest): Promise<ModelProviderSave> {
    return this.commands.createForKey(input);
  }

  delete(input: ModelProviderDeleteInput): Promise<void> {
    return this.commands.delete(input);
  }

  validateApiKey(
    input: ModelProviderApiKeyValidationInput,
  ): Promise<ModelProviderApiKeyValidation> {
    return this.commands.validateApiKey(input);
  }

  testConnection(input: ModelProviderTestConnectionInput): Promise<ModelProviderCredentialVerdict> {
    return this.commands.testConnection(input);
  }

  getCodexStatus(input: ModelProviderCodexStatusInput): Promise<ModelProviderCodexStatus> {
    return this.codex.getStatus(input);
  }

  refreshCodexForGateway(input: {
    providerRowId: string;
  }): Promise<ModelProviderCodexGatewayRefresh> {
    return this.codex.refreshForGateway(input);
  }

  isManagedProvider(input: { organizationId: string; provider: string }): boolean {
    return this.options.catalog.isManagedProvider(input);
  }

  getDefaultSnapshot(input: ModelDefaultSnapshotInput): Promise<ModelDefaultSnapshot> {
    return this.defaults.getSnapshot(input);
  }

  getInheritedValues(input: {
    projectId: string;
    scopes: ModelDefaultScope[];
    excludeConfigId?: string;
  }): Promise<ModelDefaultInheritedValues> {
    return this.defaults.getInheritedValues(input);
  }

  findResolvedDefault(input: ModelDefaultResolveInput): Promise<ModelDefaultEffective | null> {
    return this.defaults.getResolved(input).catch((error: unknown) => {
      if (HandledError.isHandled(error) && error.code === "model_default_not_found") return null;
      throw error;
    });
  }

  resolveModelForFeature(input: ModelDefaultResolveInput): Promise<ModelProviderResolution> {
    return this.resolution.resolve(input);
  }

  resolveDecisionModel(input: {
    projectId: string;
    model?: string;
  }): Promise<DecisionModelResolution> {
    return this.decisionModels.resolve(input);
  }

  listDecisionModelsForProject(input: {
    projectId: string;
  }): Promise<readonly DecisionModelChoice[]> {
    return this.decisionModels.listPickable(input);
  }

  listDecisionModelsForScopes(input: {
    projectId: string;
    scopes: readonly ModelDefaultScope[];
  }): Promise<readonly BuiltInModel[]> {
    return this.decisionModels.listPickableForScopes(input);
  }

  findAlternateModel(input: {
    projectId: string;
    featureKey: string;
    skipFromScope: ModelProviderResolution["scope"];
  }): Promise<ModelProviderAlternateResolution> {
    return this.resolution.findAlternate(input);
  }

  setDefault(input: ModelDefaultAssignmentInput): Promise<void> {
    return this.defaultWrites.set(input);
  }

  saveDefaultConfig(input: ModelDefaultConfigWriteInput): Promise<ModelDefaultConfig> {
    return this.defaultWrites.save(input);
  }

  assertApiKeyMayWriteDefaultScopes(input: ModelDefaultApiKeyScopeCheck): Promise<void> {
    return this.writeAuthorization.assertApiKeyCanWriteDefault(input.apiKey, input.scopes);
  }

  findDefaultConfig(input: { id: string }): Promise<ModelDefaultConfig | null> {
    return this.defaultWrites.getById(input).catch((error: unknown) => {
      if (HandledError.isHandled(error) && error.code === "model_default_not_found") return null;
      throw error;
    });
  }

  deleteDefaultConfig(input: ModelDefaultDeleteInput): Promise<void> {
    return this.defaultWrites.delete(input);
  }

  listCosts(input: { projectId: string }): Promise<ModelCost[]> {
    return this.costs.list(input);
  }

  listCostsWithCatalogue(input: { projectId: string }): Promise<ModelCostListRow[]> {
    return this.costs.listWithCatalogue(input);
  }

  upsertCost(input: ModelCostWriteInput): Promise<ModelCost> {
    return this.costs.upsert(input);
  }

  deleteCost(input: ModelCostDeleteInput): Promise<void> {
    return this.costs.delete(input);
  }

  async translate(input: TranslateInput): Promise<TranslateOutput> {
    const parsed = translateInputSchema.parse(input);
    const resolved = await this.defaults
      .getResolved({ projectId: parsed.projectId, featureKey: "translate.text" })
      .catch((error: unknown) => {
        if (HandledError.isHandled(error) && error.code === "model_default_not_found") {
          throw new ModelProviderInvalidError("No translation model is configured");
        }
        throw error;
      });

    return {
      translation: await this.options.translation.translate({
        ...parsed,
        model: resolved.model,
        modelProviders: this,
        privateEndpointsHeaders: await this.options.privateEndpoints.headersForProject({
          projectId: parsed.projectId,
        }),
      }),
    };
  }
}
