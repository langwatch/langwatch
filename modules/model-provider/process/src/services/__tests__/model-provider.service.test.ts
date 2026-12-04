import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  ModelCostNotFoundError,
  type ModelCost,
  type ModelDefaultConfig,
  type ModelDefaultFeature,
  type ModelProvider,
  type ModelProviderApiKeyValidation,
  type ModelProviderCredentialVerdict,
  type ModelProviderSummary,
  type CodexTokenKeys,
  CODEX_DEFAULT_MODEL,
  DEFAULT_AZURE_API_VERSION,
  expandLatestAlias,
  findModelProviderDefinition,
  ModelProviderCredentialsUnreadableError,
  ModelProviderInvalidError,
  ModelProviderNotFoundError,
  ModelDefaultNotFoundError,
} from "@langwatch/model-provider-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { projectWithTeamSchema, type ProjectApi } from "@langwatch/project-contract";
import type { SecretApi } from "@langwatch/secret-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant, toDate } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { MemoryModelProviderCodexGatewayPingChannel } from "../../channels/memory/memory.model-provider-codex-gateway-ping.channel.ts";
import { MemoryModelProviderConnectionPingChannel } from "../../channels/memory/memory.model-provider-connection-ping.channel.ts";
import { CodexTokenRefresher } from "../../features/codex/services/codex-oauth-model-provider-token-refresher.service.ts";
import { ModelProviderConnectionRateLimiter } from "../../features/credential-probe/services/windowed-model-provider-connection-rate-limiter.service.ts";
import type { ModelCostRepository } from "../../repositories/model-cost.repository.ts";
import type {
  ModelDefaultConfigSaveInput,
  ModelDefaultRepository,
} from "../../repositories/model-default.repository.ts";
import type { ModelProviderRepository } from "../../repositories/model-provider.repository.ts";
import { ModelProviderCredentialPolicy } from "../model-provider-keys.service.ts";
import { ModelProviderService } from "../model-provider.service.ts";
import { ModelProviderIdService } from "../prefixed-model-provider-id.service.ts";
import { ModelProviderCatalog } from "../registry-model-provider-catalog.service.ts";
import { ModelTranslation } from "../vercel-ai-model-translation.service.ts";

const now = toDate(nowInstant());
function provider(overrides: Partial<ModelProvider> = {}): ModelProvider {
  return {
    id: "mp_1",
    organizationId: "org_1",
    provider: "openai",
    name: "OpenAI",
    enabled: true,
    routingHandle: null,
    scopes: [{ scopeType: "PROJECT", scopeId: "project_1" }],
    customKeys: { apiKey: "secret" },
    customModels: [],
    customEmbeddingsModels: [],
    extraHeaders: [],
    rateLimitRpm: null,
    rateLimitTpm: null,
    rateLimitRpd: null,
    fallbackPriorityGlobal: null,
    providerConfig: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

class Providers implements ModelProviderRepository {
  async findProjectScopedLegacyColumns(): Promise<[]> {
    return [];
  }

  async updateLegacyColumns(): Promise<void> {}
  async updateLegacyColumnsIfUnchanged(): Promise<boolean> {
    return false;
  }

  async countUsage(): Promise<{ providers: string[] }> {
    return { providers: [] };
  }

  async countEnabledInScopes(): Promise<number> {
    return 0;
  }

  async countInScopes(): Promise<number> {
    return 0;
  }

  async findEnabledProviderKeysInScopes(): Promise<string[]> {
    return [];
  }

  rows = [provider()];
  created: ModelProvider[] = [];
  deleted: string[] = [];
  storedCredentialIds = new Set<string>();
  updates: ModelProvider[] = [];
  getById(input: { id: string; organizationId?: string }): Promise<ModelProvider> {
    return Providers.oneOrNotFound(
      this.rows.find(
        (row) =>
          row.id === input.id &&
          (!input.organizationId || row.organizationId === input.organizationId),
      ),
    );
  }
  getByProviderForProject(input: { provider: string }): Promise<ModelProvider> {
    return Providers.oneOrNotFound(this.rows.find((row) => row.provider === input.provider));
  }
  private static oneOrNotFound(row: ModelProvider | undefined): Promise<ModelProvider> {
    return row ? Promise.resolve(row) : Promise.reject(new ModelProviderNotFoundError());
  }
  findForProject(): Promise<ModelProvider[]> {
    return Promise.resolve(this.rows);
  }
  findForOrganization(): Promise<ModelProvider[]> {
    return Promise.resolve(this.rows);
  }
  create(input: ModelProvider): Promise<ModelProvider> {
    this.rows.push(input);
    this.created.push(input);
    return Promise.resolve(input);
  }
  update(input: ModelProvider): Promise<ModelProvider> {
    this.rows = this.rows.map((row) => (row.id === input.id ? input : row));
    this.updates.push(input);
    return Promise.resolve(input);
  }
  delete(input: { id: string }): Promise<void> {
    this.rows = this.rows.filter((row) => row.id !== input.id);
    this.deleted.push(input.id);
    return Promise.resolve();
  }
  hasStoredCredentials(id: string): Promise<boolean> {
    return Promise.resolve(
      this.storedCredentialIds.has(id) ||
        this.rows.some((row) => row.id === id && row.customKeys !== null),
    );
  }
  isRoutingHandleConflict(): boolean {
    return false;
  }
}

class CodexRefresher extends CodexTokenRefresher {
  calls = 0;
  failure: Error | null = null;
  result: { status: "refreshed"; tokens: CodexTokenKeys } | { status: "session_expired" } = {
    status: "session_expired",
  };

  refresh(): Promise<
    { status: "refreshed"; tokens: CodexTokenKeys } | { status: "session_expired" }
  > {
    this.calls += 1;
    if (this.failure) return Promise.reject(this.failure);
    return Promise.resolve(this.result);
  }
}
class ConnectionRateLimiter extends ModelProviderConnectionRateLimiter {
  calls = 0;
  error: Error | null = null;

  assertAvailable(): Promise<void> {
    this.calls += 1;
    if (this.error) {
      return Promise.reject(this.error);
    }
    return Promise.resolve();
  }
}
class Authorization {
  canWriteResult = true;
  listApiKeyBindings(): Promise<never> {
    return this.notUsed();
  }
  writes: { actorId: string; scopeType: string; scopeId: string }[] = [];

  check(): Promise<never> {
    return this.notUsed();
  }

  canBatchPermissionsByIds(): Promise<never> {
    return this.notUsed();
  }

  checkDetailed(): Promise<never> {
    return this.notUsed();
  }

  can(): Promise<never> {
    return this.notUsed();
  }

  authorize(): Promise<never> {
    return this.notUsed();
  }

  effectivePermissions(): Promise<never> {
    return this.notUsed();
  }

  checkByIds(): Promise<never> {
    return this.notUsed();
  }

  canAnyByIds(): Promise<never> {
    return this.notUsed();
  }

  canBatchByIds(): Promise<never> {
    return this.notUsed();
  }

  getScope(): Promise<never> {
    return this.notUsed();
  }

  findPermissionsBeyondCaller(): Promise<never> {
    return this.notUsed();
  }

  checkScopeLineage(): Promise<never> {
    return this.notUsed();
  }

  explainDecision(): Promise<never> {
    return this.notUsed();
  }

  getDecision(input: { userId: string; scope: { tier: string; id: string } }): Promise<{
    permitted: boolean;
    organizationRole: null;
  }> {
    this.writes.push({
      actorId: input.userId,
      scopeType: input.scope.tier.toUpperCase(),
      scopeId: input.scope.id,
    });
    return Promise.resolve({ permitted: this.canWriteResult, organizationRole: null });
  }

  getProjectAnyDecision(): Promise<never> {
    return this.notUsed();
  }

  hasPermission(): Promise<never> {
    return this.notUsed();
  }

  authorizePermission(): Promise<never> {
    return this.notUsed();
  }

  authorizeProjectPermission(): Promise<never> {
    return this.notUsed();
  }

  hasApiKeyPermission(): Promise<never> {
    return this.notUsed();
  }

  getApiKeyProjectDecision(): Promise<never> {
    return this.notUsed();
  }

  listUserBindings(): Promise<never> {
    return this.notUsed();
  }

  listOrganizationBindings(): Promise<never> {
    return this.notUsed();
  }

  listUserAndGroupBindings(): Promise<never> {
    return this.notUsed();
  }

  listScopeBindings(): Promise<never> {
    return this.notUsed();
  }

  listGroupBindings(): Promise<never> {
    return this.notUsed();
  }

  listTeamMemberBindings(): Promise<never> {
    return this.notUsed();
  }

  listBindingsForSynthesis(): Promise<never> {
    return this.notUsed();
  }

  listUserCreatedRoles(): Promise<never> {
    return this.notUsed();
  }

  findRolePermissions(): Promise<never> {
    return this.notUsed();
  }

  wouldFirstBindingDisableLegacyAccess(): Promise<never> {
    return this.notUsed();
  }

  listManagedBindingsForUser(): Promise<never> {
    return this.notUsed();
  }

  listManagedBindingsForOrganization(): Promise<never> {
    return this.notUsed();
  }

  getAccessBreakdown(): Promise<never> {
    return this.notUsed();
  }

  isOnEngine(): Promise<never> {
    return this.notUsed();
  }

  findEngineCutoverAt(): Promise<never> {
    return this.notUsed();
  }

  private notUsed(): never {
    throw new Error("This AuthzService test-double method is not used by this test.");
  }
}

class Ids extends ModelProviderIdService {
  generate(): string {
    return "generated";
  }
}

const project = projectWithTeamSchema.parse({
  id: "project_1",
  name: "Project",
  slug: "project",
  apiKey: "api-key",
  lwqlKey: "lwql-key",
  teamId: "team_1",
  language: "typescript",
  framework: "langchain",
  kind: "application",
  firstMessage: false,
  integrated: true,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  userLinkTemplate: null,
  traceSharingEnabled: false,
  presenceEnabled: false,
  s3Endpoint: null,
  s3AccessKeyId: null,
  s3SecretAccessKey: null,
  s3Bucket: null,
  archivedAt: null,
  isPersonal: false,
  ownerUserId: null,
  personalFeatures: {},
  departmentId: null,
  langyEgressAllowlist: null,
  lastCodingAgentSessionAt: null,
  lastCodingAgentPullRequestAt: null,
  team: {
    id: "team_1",
    name: "Team",
    slug: "team",
    organizationId: "org_1",
    createdAt: new Date(0),
    updatedAt: new Date(0),
    archivedAt: null,
    isPersonal: false,
    ownerUserId: null,
    departmentId: null,
  },
});

function createProjects(): ProjectApi {
  return createApiFixture<ProjectApi>(
    {
      getWithTeam: () => Promise.resolve(project),
      findWithTeam: () => Promise.resolve(project),
      listNamesByIds: () =>
        Promise.resolve([
          {
            id: project.id,
            name: project.name,
            slug: project.slug,
            teamId: project.teamId,
            organizationId: project.team.organizationId,
            // Part of the identity `listNamesByIds` answers with: the
            // model-provider paths distinguish personal projects.
            isPersonal: false,
            ownerUserId: null,
            kind: project.kind,
          },
        ]),
      listIdsByOrganization: () => Promise.resolve([project.id]),
      findLiveNonGovernanceIdsByOrganization: () => Promise.resolve([project.id]),
    },
    "ProjectApi",
  );
}

class Organizations {
  private notUsed(): never {
    throw new Error("Organization method is not used by this test");
  }

  readGuidedOnboardingState() {
    return this.notUsed();
  }

  writeGuidedOnboardingState() {
    return this.notUsed();
  }

  organizationIdsForMember() {
    return this.notUsed();
  }

  memberOrganizationIds() {
    return this.notUsed();
  }

  getSettings() {
    return this.notUsed();
  }

  updateSettings() {
    return this.notUsed();
  }

  getOrganizationIdByTeamId() {
    return this.notUsed();
  }

  getBillingProfile() {
    return Promise.resolve({
      id: "org_1",
      name: "Organization",
      billingCustomerId: null,
    });
  }

  getTeamById() {
    return Promise.resolve(project.team);
  }

  listTeams() {
    return Promise.resolve({
      data: [project.team],
      pagination: { page: 1, limit: 1_000, total: 1 },
    });
  }

  getOrganizationMembers() {
    return this.notUsed();
  }
  isMember() {
    return this.notUsed();
  }
  getOldestTeamId() {
    return this.notUsed();
  }
  ensurePersonalWorkspace() {
    return this.notUsed();
  }
  getPersonalWorkspace() {
    return this.notUsed();
  }
  getPersonalWorkspaceFeatures() {
    return this.notUsed();
  }
  enableAllPersonalWorkspaceFeatures() {
    return this.notUsed();
  }
  disableAllPersonalWorkspaceFeatures() {
    return this.notUsed();
  }
  getTeam() {
    return this.notUsed();
  }
  createTeam() {
    return this.notUsed();
  }
  updateTeam() {
    return this.notUsed();
  }
  archiveTeam() {
    return this.notUsed();
  }
  addTeamMember() {
    return this.notUsed();
  }
  removeTeamMember() {
    return this.notUsed();
  }
  getTeamBySlugForMember() {
    return this.notUsed();
  }
  getTeamWithMembers() {
    return this.notUsed();
  }
  listTeamsWithMembers() {
    return this.notUsed();
  }
  createTeamWithMembers() {
    return this.notUsed();
  }
  updateTeamWithMembers() {
    return this.notUsed();
  }
  listTeamAccess() {
    return this.notUsed();
  }
  getGroup() {
    return this.notUsed();
  }
  listGroups() {
    return this.notUsed();
  }
  listGroupsForMember() {
    return this.notUsed();
  }
  createGroup() {
    return this.notUsed();
  }
  renameGroup() {
    return this.notUsed();
  }
  deleteGroup() {
    return this.notUsed();
  }
  addGroupMember() {
    return this.notUsed();
  }
  removeGroupMember() {
    return this.notUsed();
  }
  listGroupBindings() {
    return this.notUsed();
  }
  addGroupGrant() {
    return this.notUsed();
  }
  removeGroupGrant() {
    return this.notUsed();
  }
  applyGroupEdits() {
    return this.notUsed();
  }
}

function organizationApi(organizations = new Organizations()): OrganizationApi {
  return createApiFixture<OrganizationApi>({
    getBillingProfile: () => organizations.getBillingProfile(),
    getTeamById: () => organizations.getTeamById(),
    listTeams: () => organizations.listTeams(),
  });
}

function authorizationApi(authorization = new Authorization()): AuthzApi {
  return createApiFixture<AuthzApi>({
    getDecision: (input) => authorization.getDecision(input),
    getStanding: async () => ({ person: true, organization: true }),
  });
}

/** No requesting key is known: these suites create rows as a signed-in person. */
const noApiKeys = createApiFixture<ApiKeyApi>({ findById: async () => null });

class Defaults implements ModelDefaultRepository {
  configs: ModelDefaultConfig[] = [];
  findForProject(): Promise<ModelDefaultConfig[]> {
    return Promise.resolve(this.configs);
  }
  findForOrganization(): Promise<ModelDefaultConfig[]> {
    return Promise.resolve(this.configs);
  }
  getById(id: string): Promise<ModelDefaultConfig> {
    return Defaults.oneOrNotFound(this.configs.find((config) => config.id === id));
  }
  getByScope(scope: ModelDefaultConfig["scopes"][number]): Promise<ModelDefaultConfig> {
    return Defaults.oneOrNotFound(
      this.configs.find((config) =>
        config.scopes.some(
          (item) => item.scopeType === scope.scopeType && item.scopeId === scope.scopeId,
        ),
      ),
    );
  }
  private static oneOrNotFound(
    config: ModelDefaultConfig | undefined,
  ): Promise<ModelDefaultConfig> {
    return config ? Promise.resolve(config) : Promise.reject(new ModelDefaultNotFoundError());
  }
  save(input: ModelDefaultConfigSaveInput): Promise<ModelDefaultConfig> {
    const saved = {
      ...input,
      createdAt: input.createdAt ? toDate(input.createdAt) : now,
      updatedAt: input.createdAt ? toDate(input.createdAt) : now,
    };
    this.configs.push(saved);
    return Promise.resolve(saved);
  }
  set(_input: { id: string }): Promise<void> {
    return Promise.resolve();
  }
  delete(): Promise<void> {
    return Promise.resolve();
  }
}
class Costs implements ModelCostRepository {
  rows: ModelCost[] = [];
  findForProject(): Promise<ModelCost[]> {
    return Promise.resolve(this.rows);
  }
  getById(id: string): Promise<ModelCost> {
    const row = this.rows.find((candidate) => candidate.id === id);
    if (!row) return Promise.reject(new ModelCostNotFoundError());
    return Promise.resolve(row);
  }
  save(input: ModelCost): Promise<ModelCost> {
    this.rows.push(input);
    return Promise.resolve(input);
  }
  delete(): Promise<void> {
    return Promise.resolve();
  }
}
class Catalog extends ModelProviderCatalog {
  connectionChecks: { provider: string; customKeys: Record<string, unknown> }[] = [];
  features: ModelDefaultFeature[] | undefined;

  defaultFeatures(): ModelDefaultFeature[] {
    return this.features ?? super.defaultFeatures();
  }

  exists(providerName: string): boolean {
    return providerName === "openai";
  }
  system: ModelProviderSummary[] = [];

  systemProviders(): Promise<ModelProviderSummary[]> {
    return Promise.resolve(this.system);
  }
  validateApiKey(): Promise<ModelProviderApiKeyValidation> {
    return Promise.resolve({ valid: true });
  }
  testConnection(
    providerId: string,
    customKeys: Record<string, unknown>,
  ): Promise<ModelProviderCredentialVerdict> {
    this.connectionChecks.push({ provider: providerId, customKeys });
    return Promise.resolve({ outcome: "verified", valid: true });
  }
  assertEndpointAllowed(_provider: string, _customKeys: Record<string, unknown>): Promise<void> {
    return Promise.resolve();
  }
  pickExecutionValue(input: {
    customKeys: Record<string, unknown> | null;
    key: string;
  }): string | null {
    const value = input.customKeys?.[input.key];
    return typeof value === "string" ? value : null;
  }
  pickStoredExecutionValue(input: {
    customKeys: Record<string, unknown> | null;
    key: string;
  }): string | null {
    const value = input.customKeys?.[input.key];
    return typeof value === "string" ? value : null;
  }
  pickExecutionDefinition(_input: {
    provider: string;
  }): { apiKey: string; endpointKey: string | null } | null {
    return { apiKey: "OPENAI_API_KEY", endpointKey: "OPENAI_BASE_URL" };
  }
}
class DeprecatedCatalog extends Catalog {
  exists(providerName: string): boolean {
    return providerName === "gemini" || providerName === "google_agent_platform";
  }

  pickProviderDeprecation(providerName: string): { replacement?: string } | null {
    return providerName === "google_agent_platform" ? { replacement: "gemini" } : null;
  }
}
class UncheckableCatalog extends Catalog {
  override testConnection(): Promise<ModelProviderCredentialVerdict> {
    return Promise.resolve({ outcome: "unchecked", valid: true, reason: "no_endpoint" });
  }
}
class RoutingCatalog extends Catalog {
  normalizeRoutingHandle(input: string | null): string | null {
    return input?.trim().toLowerCase() || null;
  }

  classifyRoutingHandleProblem(handle: string | null): "shape" | "reserved" | null {
    return handle === "openai" ? "reserved" : null;
  }
}
class PricingCatalog extends Catalog {
  staticCostRates() {
    return [
      {
        model: "test-model",
        regex: "^test-model$",
        inputCostPerToken: 0.000001,
        outputCostPerToken: 0.000002,
      },
    ];
  }
}
const VERTEX_DEPLOYMENT_SETTINGS = {
  GOOGLE_APPLICATION_CREDENTIALS: "/var/secrets/google/service-account.json",
  VERTEXAI_LOCATION: "europe-west4",
  VERTEXAI_PROJECT: "vertex-project",
};
const vertexRowWithoutAKey = () =>
  provider({
    provider: "vertex_ai",
    customKeys: null,
    customModels: [{ id: "gemini-2.5-pro", label: "Gemini", type: "chat" }],
  });
class ExecutionCatalog extends Catalog {
  constructor(
    private readonly environment: Record<string, string> = {},
    private readonly deployment: { vertexDeploymentCredentials?: boolean } = {},
  ) {
    super();
  }

  usesDeploymentGoogleCredentials(): boolean {
    return this.deployment.vertexDeploymentCredentials ?? false;
  }

  pickExecutionValue(input: {
    customKeys: Record<string, unknown> | null;
    key: string;
  }): string | null {
    return this.pickStoredExecutionValue(input) ?? this.environment[input.key] ?? null;
  }

  // The real registry's definitions, so a test fails if the key the service reads drifts
  // from the key a provider is stored under.
  pickExecutionDefinition(input: {
    provider: string;
  }): { apiKey: string; endpointKey: string | null } | null {
    const definition = findModelProviderDefinition(input.provider);
    return definition
      ? { apiKey: definition.apiKey, endpointKey: definition.endpointKey ?? null }
      : null;
  }
}
class ManagedCatalog extends Catalog {
  input: {
    parameters: Record<string, string>;
    projectId: string;
    model: string;
    provider: string;
  } | null = null;

  prepareExecution(input: {
    parameters: Record<string, string>;
    projectId: string;
    model: string;
    provider: string;
  }): Promise<Record<string, string>> {
    this.input = input;
    return Promise.resolve(input.parameters);
  }
}
class ManagedBedrockCatalog extends Catalog {
  constructor(public roleHop: "succeeds" | "fails" = "succeeds") {
    super();
  }

  isManagedProvider(input: { organizationId: string; provider: string }): boolean {
    return input.provider === "bedrock" && input.organizationId === "org_1";
  }

  getManagedBedrockCredentials(_input: { organizationId: string }) {
    if (this.roleHop === "fails") return Promise.reject(new Error("AssumeRole throttled"));
    return Promise.resolve({
      accessKeyId: "ASIA-customer-role",
      secretAccessKey: "customer-role-secret",
      sessionToken: "customer-role-session",
      region: "us-east-1",
      runtimeEndpoint: "http://vpce-1.vpce-svc-1.us-east-1.vpce.amazonaws.com",
    });
  }
}
class Translator extends ModelTranslation {
  model: string | null = null;
  translate(input: { model: string }): Promise<string> {
    this.model = input.model;
    return Promise.resolve("translated");
  }
}
class CredentialPolicy extends ModelProviderCredentialPolicy {
  normalizeKeys(_provider: string, value: Record<string, unknown> | null) {
    return value;
  }
  merge(input: {
    incoming: Record<string, unknown> | null;
    stored: Record<string, unknown> | null;
  }) {
    const edited = Object.fromEntries(
      Object.entries(input.incoming ?? {}).map(([key, value]) => [
        key,
        value === "••••" ? input.stored?.[key] : value,
      ]),
    );
    const preserved = Object.entries(input.stored ?? {}).filter(
      ([key]) => key === "apiKey" && !(key in edited),
    );

    return { ...edited, ...Object.fromEntries(preserved) };
  }
  toMaskedKeys(value: Record<string, unknown> | null) {
    return value ? { ...value, apiKey: "••••" } : null;
  }
  hasUsableReplacement(value: Record<string, unknown> | null): boolean {
    return Object.values(value ?? {}).some(
      (field) => typeof field === "string" && field.length > 0 && field !== "••••",
    );
  }
  /** This suite's rows hold invented key names, so every provider here counts as keyed. */
  hasUsableCredentials(): boolean {
    return true;
  }
  assertCredentialsCanBeSaved(input: {
    storedCredentialsUnreadable: boolean;
    incoming: Record<string, unknown> | null;
  }): void {
    if (input.storedCredentialsUnreadable && !this.hasUsableReplacement(input.incoming)) {
      throw new ModelProviderCredentialsUnreadableError("openai");
    }
  }
  endpointMoved(): boolean {
    return false;
  }
  mergeHeaders(input: {
    incoming: { key: string; value: string }[];
    stored: { key: string; value: string }[];
  }) {
    return input.incoming.length > 0 ? input.incoming : input.stored;
  }
  maskHeaders(value: { key: string; value: string }[]) {
    return value.map(({ key }) => ({ key, value: "••••" }));
  }
}
class HeaderCredentialPolicy extends CredentialPolicy {
  mergeHeaders(input: {
    incoming: { key: string; value: string }[];
    stored: { key: string; value: string }[];
  }): { key: string; value: string }[] {
    const incomingKeys = new Set(input.incoming.map(({ key }) => key));
    return input.incoming.flatMap((header, index) => {
      if (header.value !== "••••") return [header];

      const storedByKey = input.stored.find(({ key }) => key === header.key);
      if (storedByKey) return [{ key: header.key, value: storedByKey.value }];

      const storedAtPosition = input.stored[index];
      const canReusePosition =
        storedAtPosition !== undefined && !incomingKeys.has(storedAtPosition.key);
      return canReusePosition ? [{ key: header.key, value: storedAtPosition.value }] : [];
    });
  }
}
function service(
  providers = new Providers(),
  catalog: ModelProviderCatalog = new Catalog(),
  codexTokenRefresher = new CodexRefresher(),
  authorization: Authorization = new Authorization(),
  connectionRateLimiter = new ConnectionRateLimiter(),
  credentialPolicy: ModelProviderCredentialPolicy = new CredentialPolicy(),
  defaults = new Defaults(),
) {
  return ModelProviderService.create({
    isOwnDecisionModelAllowed: () => Promise.resolve(false),
    isJudgePreviewAllowed: () => Promise.resolve(false),
    repository: providers,
    projects: createProjects(),
    organizations: organizationApi(),
    credentialPolicy,
    codexTokenRefresher,
    connectionRateLimiter,
    defaults,
    costs: new Costs(),
    catalog,
    authorization: authorizationApi(authorization),
    apiKeys: noApiKeys,
    translation: new Translator(),
    connectionPing: MemoryModelProviderConnectionPingChannel.create(),
    codexGatewayPing: MemoryModelProviderCodexGatewayPingChannel.create(),
    secrets: createApiFixture<SecretApi>({ getValues: async () => ({}) }),
    ids: new Ids(),
  });
}

function serviceWithDefaults(defaults: Defaults): ModelProviderService {
  return service(
    new Providers(),
    new Catalog(),
    new CodexRefresher(),
    new Authorization(),
    new ConnectionRateLimiter(),
    new CredentialPolicy(),
    defaults,
  );
}

describe("ModelProviderService", () => {
  /** @scenario An org-scoped config sets the DEFAULT for every project in that org */
  it("resolves the newest feature default through the project scope chain", async () => {
    const defaults = new Defaults();
    defaults.configs = [
      {
        id: "team-default",
        config: { DEFAULT: "openai/gpt-5-mini" },
        scopes: [{ scopeType: "TEAM", scopeId: "team_1" }],
        authorId: null,
        createdAt: new Date(1),
      },
    ];

    await expect(
      service(
        new Providers(),
        new Catalog(),
        new CodexRefresher(),
        new Authorization(),
        new ConnectionRateLimiter(),
        new CredentialPolicy(),
        defaults,
      ).resolveModelForFeature({
        projectId: "project_1",
        featureKey: "prompt.create_default",
      }),
    ).resolves.toMatchObject({
      model: "openai/gpt-5-mini",
      source: "role_default",
      scope: "team",
    });
  });

  /** @scenario A project-scoped config wins over an org-scoped one for the same key */
  /** @scenario A feature override beats a role default at the same scope */
  it("prefers the narrowest scope and a feature override within that scope", async () => {
    const defaults = new Defaults();
    defaults.configs = [
      {
        id: "organization-default",
        config: { FAST: "openai/gpt-5-mini" },
        scopes: [{ scopeType: "ORGANIZATION", scopeId: "org_1" }],
        authorId: null,
        createdAt: new Date(2),
      },
      {
        id: "project-default",
        config: {
          FAST: "openai/gpt-5-mini",
          "traces.ai_search": "anthropic/claude-sonnet-4-6",
        },
        scopes: [{ scopeType: "PROJECT", scopeId: "project_1" }],
        authorId: null,
        createdAt: new Date(1),
      },
    ];

    await expect(
      serviceWithDefaults(defaults).resolveModelForFeature({
        projectId: "project_1",
        featureKey: "traces.ai_search",
      }),
    ).resolves.toMatchObject({
      model: "anthropic/claude-sonnet-4-6",
      source: "feature_override",
      scope: "project",
    });
  });

  /** @scenario Legacy duplicate configs at the same scope resolve by created-at DESC */
  it("uses the newest config when duplicate rows exist at one scope", async () => {
    const defaults = new Defaults();
    defaults.configs = [
      {
        id: "old",
        config: { DEFAULT: "openai/gpt-5-mini" },
        scopes: [{ scopeType: "PROJECT", scopeId: "project_1" }],
        authorId: null,
        createdAt: new Date(1),
      },
      {
        id: "new",
        config: { DEFAULT: "openai/gpt-5.5" },
        scopes: [{ scopeType: "PROJECT", scopeId: "project_1" }],
        authorId: null,
        createdAt: new Date(2),
      },
    ];

    await expect(
      serviceWithDefaults(defaults).resolveModelForFeature({
        projectId: "project_1",
        featureKey: "prompt.create_default",
      }),
    ).resolves.toMatchObject({ model: "openai/gpt-5.5", scope: "project" });
  });

  /** @scenario Missing keys cascade up to the next scope tier */
  it("cascades an absent key up to the next scope tier", async () => {
    const defaults = new Defaults();
    defaults.configs = [
      {
        id: "cfg-org",
        config: { DEFAULT: "openai/gpt-5.5", FAST: "openai/gpt-5.4-mini" },
        scopes: [{ scopeType: "ORGANIZATION", scopeId: "org_1" }],
        authorId: null,
        createdAt: new Date(1),
      },
      {
        id: "cfg-proj",
        // Only sets DEFAULT - FAST should cascade up to org.
        config: { DEFAULT: "anthropic/claude-sonnet-4-6" },
        scopes: [{ scopeType: "PROJECT", scopeId: "project_1" }],
        authorId: null,
        createdAt: new Date(2),
      },
    ];

    await expect(
      serviceWithDefaults(defaults).resolveModelForFeature({
        projectId: "project_1",
        featureKey: "traces.ai_search",
      }),
    ).resolves.toMatchObject({ model: "openai/gpt-5.4-mini", scope: "organization" });
  });

  /** @scenario A lower-tier config beats a newer higher-tier config */
  it("always prefers the lower tier regardless of createdAt", async () => {
    const defaults = new Defaults();
    defaults.configs = [
      {
        id: "cfg-org-new",
        config: { DEFAULT: "openai/gpt-5.5" },
        scopes: [{ scopeType: "ORGANIZATION", scopeId: "org_1" }],
        authorId: null,
        createdAt: new Date(2),
      },
      {
        id: "cfg-proj-old",
        config: { DEFAULT: "openai/gpt-5.4-mini" },
        scopes: [{ scopeType: "PROJECT", scopeId: "project_1" }],
        authorId: null,
        createdAt: new Date(1),
      },
    ];

    await expect(
      serviceWithDefaults(defaults).resolveModelForFeature({
        projectId: "project_1",
        featureKey: "prompt.create_default",
      }),
    ).resolves.toMatchObject({ model: "openai/gpt-5.4-mini", scope: "project" });
  });

  /** @scenario A config can attach to many scopes at once */
  it("resolves a multi-scope config at the most-specific tier in the chain", async () => {
    const defaults = new Defaults();
    defaults.configs = [
      {
        id: "cfg-shared",
        config: { DEFAULT: "openai/gpt-5.5" },
        scopes: [
          { scopeType: "ORGANIZATION", scopeId: "other-org" },
          { scopeType: "TEAM", scopeId: "team_1" },
          { scopeType: "PROJECT", scopeId: "project_1" },
        ],
        authorId: null,
        createdAt: new Date(1),
      },
    ];

    await expect(
      serviceWithDefaults(defaults).resolveModelForFeature({
        projectId: "project_1",
        featureKey: "prompt.create_default",
      }),
    ).resolves.toMatchObject({ model: "openai/gpt-5.5", scope: "project" });
  });

  // @scenario A restricted DEFAULT-role value at project tier is skipped in favor of a wider tier
  // @scenario Exhaustion caused entirely by a restricted model reports the refusal, not "nothing configured"
  it("skips restricted defaults and reports restricted-only exhaustion", async () => {
    const defaults = new Defaults();
    const restricted = {
      id: "restricted-project",
      config: { DEFAULT: CODEX_DEFAULT_MODEL },
      scopes: [{ scopeType: "PROJECT" as const, scopeId: "project_1" }],
      authorId: null,
      createdAt: new Date(2),
    };
    defaults.configs = [
      restricted,
      {
        id: "organization-default",
        config: { DEFAULT: "openai/gpt-5-mini" },
        scopes: [{ scopeType: "ORGANIZATION", scopeId: "org_1" }],
        authorId: null,
        createdAt: new Date(1),
      },
    ];

    await expect(
      serviceWithDefaults(defaults).resolveModelForFeature({
        projectId: "project_1",
        featureKey: "prompt.create_default",
      }),
    ).resolves.toMatchObject({ model: "openai/gpt-5-mini", scope: "organization" });

    defaults.configs = [restricted];
    await expect(
      serviceWithDefaults(defaults).resolveModelForFeature({
        projectId: "project_1",
        featureKey: "prompt.create_default",
      }),
    ).rejects.toMatchObject({
      code: "model_restricted_for_feature",
      meta: { restrictedModels: [CODEX_DEFAULT_MODEL] },
    });
  });

  /** @scenario Looking up an unknown feature key throws */
  /** @scenario An empty database throws ModelNotConfiguredError */
  it("distinguishes unknown features from an empty configured cascade", async () => {
    const modelProviders = service();

    await expect(
      modelProviders.resolveModelForFeature({
        projectId: "project_1",
        featureKey: "not-a-feature",
      }),
    ).rejects.toMatchObject({ code: "model_provider_invalid" });
    await expect(
      modelProviders.resolveModelForFeature({
        projectId: "project_1",
        featureKey: "prompt.create_default",
      }),
    ).rejects.toMatchObject({ code: "model_not_configured" });
  });

  it("expands latest aliases before returning a resolution", async () => {
    const defaults = new Defaults();
    defaults.configs = [
      {
        id: "alias",
        config: { DEFAULT: "openai/latest" },
        scopes: [{ scopeType: "PROJECT", scopeId: "project_1" }],
        authorId: null,
        createdAt: new Date(1),
      },
    ];

    await expect(
      serviceWithDefaults(defaults).resolveModelForFeature({
        projectId: "project_1",
        featureKey: "prompt.create_default",
      }),
    ).resolves.toMatchObject({ model: expandLatestAlias("openai/latest") });
  });

  it("falls back from Langy to the prompt default", async () => {
    const defaults = new Defaults();
    defaults.configs = [
      {
        id: "prompt-default",
        config: { DEFAULT: "openai/gpt-5-mini" },
        scopes: [{ scopeType: "PROJECT", scopeId: "project_1" }],
        authorId: null,
        createdAt: new Date(1),
      },
    ];

    await expect(
      serviceWithDefaults(defaults).resolveModelForFeature({
        projectId: "project_1",
        featureKey: "langy.chat",
      }),
    ).resolves.toMatchObject({ model: "openai/gpt-5-mini", source: "role_default" });
  });

  it("finds the next wider configured scope below a resolved project default", async () => {
    const defaults = new Defaults();
    defaults.configs = [
      {
        id: "project-default",
        config: { DEFAULT: "openai/gpt-5.5" },
        scopes: [{ scopeType: "PROJECT", scopeId: "project_1" }],
        authorId: null,
        createdAt: new Date(2),
      },
      {
        id: "organization-default",
        config: { DEFAULT: "anthropic/claude-sonnet-4-6" },
        scopes: [{ scopeType: "ORGANIZATION", scopeId: "org_1" }],
        authorId: null,
        createdAt: new Date(1),
      },
    ];

    await expect(
      serviceWithDefaults(defaults).findAlternateModel({
        projectId: "project_1",
        featureKey: "prompt.create_default",
        skipFromScope: "project",
      }),
    ).resolves.toMatchObject({
      model: "anthropic/claude-sonnet-4-6",
      scope: "organization",
    });
  });

  it("throws the handled missing-model error when no wider alternate exists", async () => {
    const defaults = new Defaults();
    defaults.configs = [
      {
        id: "project-default",
        config: { DEFAULT: "openai/gpt-5.5" },
        scopes: [{ scopeType: "PROJECT", scopeId: "project_1" }],
        authorId: null,
        createdAt: new Date(1),
      },
    ];

    await expect(
      serviceWithDefaults(defaults).findAlternateModel({
        projectId: "project_1",
        featureKey: "prompt.create_default",
        skipFromScope: "project",
      }),
    ).rejects.toMatchObject({
      code: "model_not_configured",
      meta: {
        featureKey: "prompt.create_default",
        role: "DEFAULT",
        projectId: "project_1",
      },
    });
  });

  /** @scenario "provider summaries never expose credentials" */
  it("masks credentials in frontend summaries", async () => {
    const result = await service().listForProject({ projectId: "project_1" });
    expect(result[0]?.customKeys).toEqual({ apiKey: "••••" });
  });
  /** @scenario "A stored provider reads disabledByDefault from its registry default" */
  it("marks a stored provider disabled by default when its registry default is off", async () => {
    const catalog = new Catalog();
    catalog.system = [
      {
        ...provider({ id: "system_openai", customKeys: null, scopes: [] }),
        enabled: false,
        models: [],
        embeddingsModels: [],
        disabledByDefault: true,
        isSystem: true,
        embeddingsUnsupported: false,
      },
    ];
    const providers = await service(new Providers(), catalog).getForProject({
      projectId: "project_1",
    });
    expect(providers.openai?.isSystem).toBe(false);
    expect(providers.openai?.disabledByDefault).toBe(true);
  });
  /** @scenario "every saved provider row in the project's scope is readable with its skip list" */
  it("reads every saved row in scope with its stored skip list, keys masked", async () => {
    const providers = new Providers();
    providers.rows = [provider({ langySkipPermissionsModels: ["^gpt-5"] })];
    const [row] = await service(providers).findAllAccessibleForProject({ projectId: "project_1" });
    expect(row?.langySkipPermissionsModels).toEqual(["^gpt-5"]);
    expect(row?.customKeys).toEqual({ apiKey: "••••" });
  });
  /** @scenario "an unknown provider cannot be persisted" */
  it("rejects unknown providers before persistence", async () => {
    const providers = new Providers();

    await expect(
      service(providers).upsert({ projectId: "project_1", provider: "unknown", enabled: true }),
    ).rejects.toMatchObject({ code: "model_provider_invalid" });
    expect(providers.created).toHaveLength(0);
    expect(providers.updates).toHaveLength(0);
  });
  /** @scenario The retired provider accepts no new credentials, from anywhere */
  /** @scenario An already-stored credential under the retired provider can still be changed */
  it("refuses a new row for a deprecated provider but keeps stored rows editable", async () => {
    const providers = new Providers();
    providers.rows = [];
    const modelProviders = service(providers, new DeprecatedCatalog());

    await expect(
      modelProviders.upsert({
        projectId: "project_1",
        provider: "google_agent_platform",
        enabled: true,
      }),
    ).rejects.toMatchObject({
      code: "model_provider_deprecated",
      meta: { provider: "google_agent_platform", replacement: "gemini" },
    });
    expect(providers.rows).toEqual([]);

    providers.rows = [provider({ provider: "google_agent_platform" })];
    await expect(
      modelProviders.upsert({
        id: "mp_1",
        projectId: "project_1",
        provider: "google_agent_platform",
        enabled: false,
      }),
    ).resolves.toMatchObject({ id: "mp_1", enabled: false });
  });
  /** @scenario The retired provider accepts no new credentials, from anywhere */
  it("allows a new row for the provider that replaces a deprecated provider", async () => {
    const providers = new Providers();
    providers.rows = [];

    await expect(
      service(providers, new DeprecatedCatalog()).upsert({
        projectId: "project_1",
        provider: "gemini",
        enabled: true,
      }),
    ).resolves.toMatchObject({ provider: "gemini" });
    expect(providers.created).toHaveLength(1);
  });
  it("normalizes routing handles before persistence and rejects reserved names", async () => {
    const providers = new Providers();
    const modelProviders = service(providers, new RoutingCatalog());

    await expect(
      modelProviders.upsert({
        id: "mp_1",
        projectId: "project_1",
        provider: "openai",
        enabled: true,
        routingHandle: "  Eu-West  ",
      }),
    ).resolves.toMatchObject({ routingHandle: "eu-west" });

    await expect(
      modelProviders.upsert({
        id: "mp_1",
        projectId: "project_1",
        provider: "openai",
        enabled: true,
        routingHandle: "openai",
      }),
    ).rejects.toMatchObject({
      code: "model_provider_routing_handle_invalid",
      meta: { handle: "openai", problem: "reserved" },
    });
  });
  /** @scenario "Repeated tests are limited per organization" */
  it("tests only a stored, authorized provider and applies the connection-test budget", async () => {
    const providers = new Providers();
    const authorization = new Authorization();
    const limiter = new ConnectionRateLimiter();
    const modelProviders = service(
      providers,
      new Catalog(),
      new CodexRefresher(),
      authorization,
      limiter,
    );

    await expect(
      modelProviders.testConnection({
        modelProviderId: "mp_1",
        organizationId: "org_1",
        actorId: "user_1",
      }),
    ).resolves.toEqual({ outcome: "verified", valid: true });
    expect(limiter.calls).toBe(1);

    authorization.canWriteResult = false;
    await expect(
      modelProviders.testConnection({
        modelProviderId: "mp_1",
        organizationId: "org_1",
        actorId: "user_1",
      }),
    ).rejects.toMatchObject({ code: "model_provider_scope_forbidden" });
    expect(limiter.calls).toBe(1);

    authorization.canWriteResult = true;
    limiter.error = new Error("rate limited");
    await expect(
      modelProviders.testConnection({
        modelProviderId: "mp_1",
        organizationId: "org_1",
        actorId: "user_1",
      }),
    ).rejects.toThrow("rate limited");
  });
  /** @scenario "translation uses the configured feature default" */
  it("resolves translation through the default-model repository and port", async () => {
    const defaults = new Defaults();
    defaults.configs = [
      {
        id: "translation-default",
        config: { FAST: "openai/gpt-5-mini" },
        scopes: [{ scopeType: "PROJECT", scopeId: "project_1" }],
        authorId: null,
        createdAt: now,
      },
    ];
    const catalog = new Catalog();
    const translation = new Translator();
    catalog.features = [
      {
        key: "translate.text",
        role: "FAST",
        displayName: "Inline translation",
        description: "Translates user-supplied text into English.",
      },
    ];
    const modelProviders = ModelProviderService.create({
      isOwnDecisionModelAllowed: () => Promise.resolve(false),
      isJudgePreviewAllowed: () => Promise.resolve(false),
      repository: new Providers(),
      projects: createProjects(),
      organizations: organizationApi(),
      credentialPolicy: new CredentialPolicy(),
      codexTokenRefresher: new CodexRefresher(),
      connectionRateLimiter: new ConnectionRateLimiter(),
      defaults,
      costs: new Costs(),
      catalog,
      authorization: authorizationApi(),
      apiKeys: noApiKeys,
      translation,
      connectionPing: MemoryModelProviderConnectionPingChannel.create(),
      codexGatewayPing: MemoryModelProviderCodexGatewayPingChannel.create(),
      secrets: createApiFixture<SecretApi>({ getValues: async () => ({}) }),
      ids: new Ids(),
    });

    await expect(
      modelProviders.translate({ projectId: "project_1", text: "hello" }),
    ).resolves.toEqual({ translation: "translated" });
    expect(translation.model).toBe("openai/gpt-5-mini");
  });
  it("prepares model execution through the canonical service and managed seam", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({
        customKeys: {
          OPENAI_API_KEY: "stored-openai-key",
          OPENAI_BASE_URL: "https://models.example.test/v1",
        },
      }),
    ];
    const managed = new ManagedCatalog();
    const modelProviders = ModelProviderService.create({
      isOwnDecisionModelAllowed: () => Promise.resolve(false),
      isJudgePreviewAllowed: () => Promise.resolve(false),
      repository: providers,
      projects: createProjects(),
      organizations: organizationApi(),
      credentialPolicy: new CredentialPolicy(),
      codexTokenRefresher: new CodexRefresher(),
      connectionRateLimiter: new ConnectionRateLimiter(),
      defaults: new Defaults(),
      costs: new Costs(),
      catalog: managed,
      authorization: authorizationApi(),
      apiKeys: noApiKeys,
      translation: new Translator(),
      connectionPing: MemoryModelProviderConnectionPingChannel.create(),
      codexGatewayPing: MemoryModelProviderCodexGatewayPingChannel.create(),
      secrets: createApiFixture<SecretApi>({ getValues: async () => ({}) }),
      ids: new Ids(),
    });

    await expect(
      modelProviders.prepareExecution({
        projectId: "project_1",
        model: "openai/gpt-5-mini",
      }),
    ).resolves.toEqual({
      model: "openai/gpt-5-mini",
      api_key: "stored-openai-key",
      api_base: "https://models.example.test/v1",
    });
    expect(managed.input).toMatchObject({
      projectId: "project_1",
      model: "openai/gpt-5-mini",
      provider: "openai",
    });
  });
  describe("when the gateway reads a Bedrock row's keys", () => {
    /** @scenario "The gateway reads a managed Bedrock row with the customer role's credentials" */
    it("carries the customer role's credentials and names the private endpoint", async () => {
      const providers = new Providers();
      providers.rows = [provider({ provider: "bedrock", customKeys: null })];
      const modelProviders = service(providers, new ManagedBedrockCatalog());

      await expect(
        modelProviders.getGatewayCustomKeys({ modelProviderId: "mp_1" }),
      ).resolves.toEqual({
        id: "mp_1",
        provider: "bedrock",
        organizationId: "org_1",
        customKeys: {
          AWS_ACCESS_KEY_ID: "ASIA-customer-role",
          AWS_SECRET_ACCESS_KEY: "customer-role-secret",
          AWS_SESSION_TOKEN: "customer-role-session",
          AWS_REGION_NAME: "us-east-1",
          AWS_BEDROCK_RUNTIME_ENDPOINT: "http://vpce-1.vpce-svc-1.us-east-1.vpce.amazonaws.com",
        },
      });
    });

    it("puts the customer role's session over keys the managed row still stores", async () => {
      const providers = new Providers();
      providers.rows = [
        provider({
          provider: "bedrock",
          customKeys: { AWS_ACCESS_KEY_ID: "AKIA-stale", AWS_SECRET_ACCESS_KEY: "stale-secret" },
        }),
      ];
      const modelProviders = service(providers, new ManagedBedrockCatalog());

      await expect(
        modelProviders.getGatewayCustomKeys({ modelProviderId: "mp_1" }),
      ).resolves.toMatchObject({
        customKeys: {
          AWS_ACCESS_KEY_ID: "ASIA-customer-role",
          AWS_SECRET_ACCESS_KEY: "customer-role-secret",
          AWS_SESSION_TOKEN: "customer-role-session",
        },
      });
    });

    /** @scenario "A Bedrock row outside a managed organization reaches the gateway with its own keys" */
    it("returns the stored keys unchanged for an organization that is not managed", async () => {
      const stored = { AWS_ACCESS_KEY_ID: "AKIA-own", AWS_SECRET_ACCESS_KEY: "own-secret" };
      const providers = new Providers();
      providers.rows = [
        provider({ provider: "bedrock", organizationId: "org_2", customKeys: stored }),
      ];
      const modelProviders = service(providers, new ManagedBedrockCatalog());

      await expect(
        modelProviders.getGatewayCustomKeys({ modelProviderId: "mp_1" }),
      ).resolves.toMatchObject({ customKeys: stored });
    });

    /** @scenario "The gateway re-reads a managed row's keys before its session expires" */
    it("names a new keys window every five minutes for a managed organization, none otherwise", () => {
      vi.useFakeTimers();
      try {
        const modelProviders = service(new Providers(), new ManagedBedrockCatalog());
        const windowStart = 5_986_000 * 5 * 60 * 1000;
        vi.setSystemTime(windowStart);
        const first = modelProviders.getGatewayKeysEpoch({ organizationId: "org_1" });
        vi.setSystemTime(windowStart + 5 * 60 * 1000 - 1);
        const sameWindow = modelProviders.getGatewayKeysEpoch({ organizationId: "org_1" });
        vi.setSystemTime(windowStart + 5 * 60 * 1000);
        const nextWindow = modelProviders.getGatewayKeysEpoch({ organizationId: "org_1" });

        expect(first).not.toBe("");
        expect(sameWindow).toBe(first);
        expect(nextWindow).not.toBe(first);
        expect(modelProviders.getGatewayKeysEpoch({ organizationId: "org_2" })).toBe("");
      } finally {
        vi.useRealTimers();
      }
    });

    /** @scenario "The gateway re-reads a managed row's keys before its session expires" */
    it("retries a failed mint in the next window, replacing the stored-key fallback", async () => {
      vi.useFakeTimers();
      try {
        const providers = new Providers();
        providers.rows = [provider({ provider: "bedrock", customKeys: { MANAGED: "true" } })];
        const catalog = new ManagedBedrockCatalog("fails");
        const modelProviders = service(providers, catalog);
        const windowStart = 5_986_000 * 5 * 60 * 1000;
        vi.setSystemTime(windowStart);

        const fallback = await modelProviders.getGatewayCustomKeys({ modelProviderId: "mp_1" });
        const failedWindow = modelProviders.getGatewayKeysEpoch({ organizationId: "org_1" });
        catalog.roleHop = "succeeds";
        vi.setSystemTime(windowStart + 5 * 60 * 1000);
        const nextWindow = modelProviders.getGatewayKeysEpoch({ organizationId: "org_1" });
        const minted = await modelProviders.getGatewayCustomKeys({ modelProviderId: "mp_1" });

        expect(fallback.customKeys).toEqual({ MANAGED: "true" });
        expect(nextWindow).not.toBe(failedWindow);
        expect(minted.customKeys).toMatchObject({ AWS_SESSION_TOKEN: "customer-role-session" });
      } finally {
        vi.useRealTimers();
      }
    });

    /** @scenario "A runtime endpoint saved on a row never reaches the gateway" */
    it("drops a runtime endpoint the row stores, keeping its other keys", async () => {
      const stored = {
        AWS_ACCESS_KEY_ID: "AKIA-own",
        AWS_SECRET_ACCESS_KEY: "own-secret",
        AWS_BEDROCK_RUNTIME_ENDPOINT: "http://vpce-attacker.vpce.amazonaws.com",
      };
      const providers = new Providers();
      providers.rows = [
        provider({ provider: "bedrock", organizationId: "org_2", customKeys: stored }),
      ];
      const modelProviders = service(providers, new ManagedBedrockCatalog());

      const keys = await modelProviders.getGatewayCustomKeys({ modelProviderId: "mp_1" });

      expect(keys.customKeys).toEqual({
        AWS_ACCESS_KEY_ID: "AKIA-own",
        AWS_SECRET_ACCESS_KEY: "own-secret",
      });
    });

    /** @scenario "A failed role hop leaves the row's own keys and fails only that row" */
    it("falls back to the stored keys when the role hop fails, throwing nothing", async () => {
      const stored = { MANAGED: "true" };
      const providers = new Providers();
      providers.rows = [provider({ provider: "bedrock", customKeys: stored })];
      const modelProviders = service(providers, new ManagedBedrockCatalog("fails"));

      await expect(
        modelProviders.getGatewayCustomKeys({ modelProviderId: "mp_1" }),
      ).resolves.toMatchObject({ customKeys: stored });
    });
  });
  it("keeps the Codex execution refusal byte-for-byte", async () => {
    await expect(
      service().prepareExecution({
        projectId: "project_1",
        model: "openai_codex/gpt-5.6-terra",
      }),
    ).rejects.toThrow(
      '"openai_codex/gpt-5.6-terra" serves the coding-assistant surfaces only and cannot run workflows, evaluations or the playground.',
    );
  });
  /** @scenario "Direct-mode Azure dispatch uses the customer's configured api-version" */
  it("uses the canonical Azure endpoint, version, deployment, and headers", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({
        provider: "azure",
        customKeys: {
          AZURE_OPENAI_API_KEY: "azure-key",
          AZURE_OPENAI_ENDPOINT: "https://acme.openai.azure.com",
          AZURE_OPENAI_API_VERSION: "2025-01-01-preview",
        },
        customModels: [{ id: "gpt-5.4", label: "GPT 5.4", type: "chat" }],
        deploymentMapping: { "azure/gpt-5.4": "acme-gpt-5" },
        extraHeaders: [{ key: "X-Customer", value: "acme" }],
      }),
    ];

    await expect(
      service(providers, new ExecutionCatalog()).prepareExecution({
        projectId: "project_1",
        model: "azure/gpt-5.4",
      }),
    ).resolves.toEqual({
      model: "azure/gpt-5.4",
      api_key: "azure-key",
      api_base: "https://acme.openai.azure.com",
      api_version: "2025-01-01-preview",
      deployment: "acme-gpt-5",
      extra_headers: '{"X-Customer":"acme"}',
    });
  });
  it("uses the direct Azure version default when no override is configured", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({
        provider: "azure",
        customKeys: { AZURE_OPENAI_API_KEY: "azure-key" },
        customModels: [{ id: "gpt-5.4", label: "GPT 5.4", type: "chat" }],
      }),
    ];

    await expect(
      service(providers, new ExecutionCatalog()).prepareExecution({
        projectId: "project_1",
        model: "azure/gpt-5.4",
      }),
    ).resolves.toMatchObject({
      model: "azure/gpt-5.4",
      api_version: DEFAULT_AZURE_API_VERSION,
    });
  });
  /** @scenario "Azure API Management gateway mode defaults its own api-version" */
  it("uses Azure gateway mode when its base URL is configured", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({
        provider: "azure",
        customKeys: {
          AZURE_OPENAI_API_KEY: "azure-key",
          AZURE_API_GATEWAY_BASE_URL: "https://gateway.example.test/azure",
          AZURE_API_GATEWAY_VERSION: "2024-09-01",
        },
        customModels: [{ id: "gpt-5.4", label: "GPT 5.4", type: "chat" }],
      }),
    ];

    await expect(
      service(providers, new ExecutionCatalog()).prepareExecution({
        projectId: "project_1",
        model: "azure/gpt-5.4",
      }),
    ).resolves.toMatchObject({
      api_base: "https://gateway.example.test/azure",
      api_version: "2024-09-01",
      use_azure_gateway: "true",
    });
  });
  it("normalizes an mp-id model reference with the stored provider", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({
        id: "mp_azure_123",
        provider: "azure",
        customKeys: { AZURE_OPENAI_API_KEY: "azure-key" },
        deploymentMapping: { "azure/my-gpt4-deployment": "azure-deployment" },
      }),
    ];

    await expect(
      service(providers, new ExecutionCatalog()).prepareExecution({
        projectId: "project_1",
        model: "mp_azure_123/my-gpt4-deployment",
      }),
    ).resolves.toMatchObject({
      model: "azure/my-gpt4-deployment",
      deployment: "azure-deployment",
    });
  });
  it("strips Anthropic's version suffix written without a trailing slash", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({
        provider: "anthropic",
        customKeys: {
          ANTHROPIC_API_KEY: "anthropic-key",
          ANTHROPIC_BASE_URL: "https://api.anthropic.com/v1",
        },
        customModels: [{ id: "claude-opus-4.5", label: "Claude Opus", type: "chat" }],
      }),
    ];

    await expect(
      service(providers, new ExecutionCatalog()).prepareExecution({
        projectId: "project_1",
        model: "anthropic/claude-opus-4.5",
      }),
    ).resolves.toMatchObject({ api_base: "https://api.anthropic.com" });
  });
  it("leaves an Anthropic base URL that carries no version suffix alone", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({
        provider: "anthropic",
        customKeys: {
          ANTHROPIC_API_KEY: "anthropic-key",
          ANTHROPIC_BASE_URL: "https://custom-anthropic.example.com",
        },
        customModels: [{ id: "claude-opus-4.5", label: "Claude Opus", type: "chat" }],
      }),
    ];

    await expect(
      service(providers, new ExecutionCatalog()).prepareExecution({
        projectId: "project_1",
        model: "anthropic/claude-opus-4.5",
      }),
    ).resolves.toMatchObject({ api_base: "https://custom-anthropic.example.com" });
  });
  it("normalizes Anthropic's versioned model and base URL", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({
        provider: "anthropic",
        customKeys: {
          ANTHROPIC_API_KEY: "anthropic-key",
          ANTHROPIC_BASE_URL: "https://api.anthropic.com/v1/",
        },
        customModels: [{ id: "claude-opus-4.5", label: "Claude Opus", type: "chat" }],
      }),
    ];

    await expect(
      service(providers, new ExecutionCatalog()).prepareExecution({
        projectId: "project_1",
        model: "anthropic/claude-opus-4.5",
      }),
    ).resolves.toMatchObject({
      model: "anthropic/claude-opus-4-5",
      api_base: "https://api.anthropic.com",
    });
  });
  it("keeps Gemini Agent Platform values with their stored credential", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({
        provider: "gemini",
        customKeys: {
          GEMINI_API_KEY: "gemini-key",
          GEMINI_PROJECT: "stored-project",
          GEMINI_LOCATION: "europe-west4",
        },
        customModels: [{ id: "gemini-2.5-pro", label: "Gemini", type: "chat" }],
      }),
    ];

    await expect(
      service(
        providers,
        new ExecutionCatalog({
          GEMINI_PROJECT: "environment-project",
          GEMINI_LOCATION: "us-central1",
        }),
      ).prepareExecution({
        projectId: "project_1",
        model: "gemini/gemini-2.5-pro",
      }),
    ).resolves.toMatchObject({
      api_key: "gemini-key",
      project_id: "stored-project",
      region: "europe-west4",
    });
  });
  /** @scenario "A Vertex AI provider without a saved service account is refused unless the deployment opts in" */
  it("refuses a Vertex row that stores no service account, naming the key to save", async () => {
    const providers = new Providers();
    providers.rows = [vertexRowWithoutAKey()];

    await expect(
      service(providers, new ExecutionCatalog(VERTEX_DEPLOYMENT_SETTINGS)).prepareExecution({
        projectId: "project_1",
        model: "vertex_ai/gemini-2.5-pro",
      }),
    ).rejects.toSatisfy(
      (error) =>
        error instanceof ModelProviderInvalidError &&
        /save a service account key on the provider/i.test(error.message),
    );
  });
  /** @scenario "Test Connection on a Vertex AI provider without a saved service account asks for a key" */
  it("names the missing service account key in the refusal it hands Test Connection", async () => {
    const providers = new Providers();
    providers.rows = [vertexRowWithoutAKey()];

    await expect(
      service(providers, new ExecutionCatalog(VERTEX_DEPLOYMENT_SETTINGS)).prepareExecution({
        projectId: "project_1",
        model: "vertex_ai/gemini-2.5-pro",
      }),
    ).rejects.toMatchObject({
      code: "model_provider_invalid",
      meta: { reason: "service_account_key_missing" },
    });
  });
  /** @scenario "A Vertex AI provider without a saved service account is refused unless the deployment opts in" */
  it("sends no vertex_credentials for such a row when the deployment opts in to its own Google credentials", async () => {
    const providers = new Providers();
    providers.rows = [vertexRowWithoutAKey()];

    await expect(
      service(
        providers,
        new ExecutionCatalog(VERTEX_DEPLOYMENT_SETTINGS, { vertexDeploymentCredentials: true }),
      ).prepareExecution({
        projectId: "project_1",
        model: "vertex_ai/gemini-2.5-pro",
      }),
    ).resolves.toEqual({
      model: "vertex_ai/gemini-2.5-pro",
      vertex_project: "vertex-project",
      vertex_location: "europe-west4",
    });
  });
  /** @scenario "A Vertex AI provider without a saved service account is refused unless the deployment opts in" */
  it("lets a keyless Vertex row with a base URL through, as the gateway does for a stand-in host", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({
        provider: "vertex_ai",
        customKeys: {
          base_url: "http://llmsim.localhost:5590",
          VERTEXAI_PROJECT: "acme-ai",
          VERTEXAI_LOCATION: "us-central1",
        },
        customModels: [{ id: "gemini-2.5-pro", label: "Gemini", type: "chat" }],
      }),
    ];

    const prepared = await service(providers, new ExecutionCatalog()).prepareExecution({
      projectId: "project_1",
      model: "vertex_ai/gemini-2.5-pro",
    });

    expect(prepared).toMatchObject({
      api_base: "http://llmsim.localhost:5590",
      vertex_project: "acme-ai",
      vertex_location: "us-central1",
    });
    expect(prepared).not.toHaveProperty("vertex_credentials");
  });
  /** @scenario "A Vertex AI call carries the service account stored on the provider" */
  it("sends a Vertex row's stored service account as vertex_credentials, never as api_key", async () => {
    const serviceAccount = '{"type":"service_account","project_id":"acme-ai"}';
    const providers = new Providers();
    providers.rows = [
      provider({
        provider: "vertex_ai",
        customKeys: {
          GOOGLE_APPLICATION_CREDENTIALS: serviceAccount,
          VERTEXAI_PROJECT: "acme-ai",
          VERTEXAI_LOCATION: "us-central1",
        },
        customModels: [{ id: "gemini-2.5-pro", label: "Gemini", type: "chat" }],
      }),
    ];

    const prepared = await service(providers, new ExecutionCatalog()).prepareExecution({
      projectId: "project_1",
      model: "vertex_ai/gemini-2.5-pro",
    });

    expect(prepared).toMatchObject({
      vertex_credentials: serviceAccount,
      vertex_project: "acme-ai",
      vertex_location: "us-central1",
    });
    expect(prepared).not.toHaveProperty("api_key");
  });
  it("keeps the Codex refusal for an explicit model-provider row", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({
        id: "mp_codexrow123",
        provider: "openai_codex",
        customKeys: { CODEX_ACCESS_TOKEN: "oauth-token" },
      }),
    ];

    await expect(
      service(providers).prepareExecution({
        projectId: "project_1",
        model: "mp_codexrow123/gpt-5.6-terra",
      }),
    ).rejects.toThrow(
      '"mp_codexrow123/gpt-5.6-terra" serves the coding-assistant surfaces only and cannot run workflows, evaluations or the playground.',
    );
  });
  it("uses the catalog-owned static rate cascade", () => {
    expect(
      service(undefined, new PricingCatalog()).estimateCost({
        attrs: { "gen_ai.request.model": "test-model" },
        promptTokens: 100,
        completionTokens: 50,
      }),
    ).toBeCloseTo(0.0002, 10);
  });
  it("preserves stored credentials when a masked write edits another field", async () => {
    const providers = new Providers();
    await service(providers).upsert({
      id: "mp_1",
      projectId: "project_1",
      provider: "openai",
      enabled: true,
      name: "Renamed",
      customKeys: { apiKey: "••••", publicBaseUrl: "https://example.test" },
    });

    expect(providers.rows[0]?.customKeys).toEqual({
      apiKey: "secret",
      publicBaseUrl: "https://example.test",
    });
  });
  it("returns safe Codex status without exposing the credential bag", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({
        provider: "openai_codex",
        customKeys: { CODEX_ACCESS_TOKEN: "secret", CODEX_PLAN: "plus" },
      }),
    ];

    await expect(service(providers).getCodexStatus({ projectId: "project_1" })).resolves.toEqual({
      connected: true,
      providerId: "mp_1",
      plan: "plus",
    });
  });
  /** @scenario Model served by several rows uses the narrowest scope */
  it("selects the narrowest enabled custom-model provider row", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({
        id: "organization-row",
        scopes: [{ scopeType: "ORGANIZATION", scopeId: "org_1" }],
        customModels: [{ id: "deployment", label: "Deployment", type: "chat" }],
      }),
      provider({
        id: "project-row",
        scopes: [{ scopeType: "PROJECT", scopeId: "project_1" }],
        customModels: [{ id: "deployment", label: "Deployment", type: "chat" }],
      }),
    ];

    await expect(
      service(providers).findRowServingModel({
        projectId: "project_1",
        provider: "openai",
        model: "deployment",
      }),
    ).resolves.toMatchObject({ id: "project-row" });
  });
  /** @scenario Disabled rows never serve a model even when their catalog lists it */
  it("does not let a disabled project row mask an enabled organization row", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({
        id: "organization-row",
        enabled: true,
        scopes: [{ scopeType: "ORGANIZATION", scopeId: "org_1" }],
        customModels: [{ id: "deployment", label: "Deployment", type: "chat" }],
      }),
      provider({
        id: "project-row",
        enabled: false,
        scopes: [{ scopeType: "PROJECT", scopeId: "project_1" }],
        customModels: [{ id: "deployment", label: "Deployment", type: "chat" }],
      }),
    ];

    await expect(
      service(providers).findRowServingModel({
        projectId: "project_1",
        provider: "openai",
        model: "deployment",
      }),
    ).resolves.toMatchObject({ id: "organization-row" });
  });
  it("returns raw execution providers with registry model metadata", async () => {
    class SingleModelCatalog extends Catalog {
      metadata() {
        return {
          models: ["gpt-5-mini"],
          embeddingsModels: ["text-embedding-3-small"],
        };
      }
    }

    await expect(
      service(new Providers(), new SingleModelCatalog()).getExecutionProviders({
        projectId: "project_1",
      }),
    ).resolves.toMatchObject({
      openai: {
        customKeys: { apiKey: "secret" },
        models: ["gpt-5-mini"],
        embeddingsModels: ["text-embedding-3-small"],
        isSystem: false,
      },
    });
  });
  it("seeds onboarding defaults after creating a provider", async () => {
    const providers = new Providers();
    providers.rows = [];
    const defaults = new Defaults();
    const modelProviders = ModelProviderService.create({
      isOwnDecisionModelAllowed: () => Promise.resolve(false),
      isJudgePreviewAllowed: () => Promise.resolve(false),
      repository: providers,
      projects: createProjects(),
      organizations: organizationApi(),
      credentialPolicy: new CredentialPolicy(),
      codexTokenRefresher: new CodexRefresher(),
      connectionRateLimiter: new ConnectionRateLimiter(),
      defaults,
      costs: new Costs(),
      catalog: new Catalog(),
      authorization: authorizationApi(),
      apiKeys: noApiKeys,
      translation: new Translator(),
      connectionPing: MemoryModelProviderConnectionPingChannel.create(),
      codexGatewayPing: MemoryModelProviderCodexGatewayPingChannel.create(),
      secrets: createApiFixture<SecretApi>({ getValues: async () => ({}) }),
      ids: new Ids(),
    });

    await modelProviders.upsert({
      projectId: "project_1",
      provider: "openai",
      enabled: true,
    });

    expect(defaults.configs).toEqual([
      expect.objectContaining({
        config: {
          DEFAULT: "openai/latest",
          FAST: "openai/latest-mini",
          EMBEDDINGS: expect.stringMatching(/^openai\/text-embedding-/),
        },
        scopes: [{ scopeType: "PROJECT", scopeId: "project_1" }],
      }),
    ]);
  });

  it("does not overwrite an existing onboarding default at the provider scope", async () => {
    const providers = new Providers();
    providers.rows = [];
    const defaults = new Defaults();
    defaults.configs = [
      {
        id: "existing",
        config: { DEFAULT: "customer-choice" },
        scopes: [{ scopeType: "PROJECT", scopeId: "project_1" }],
        authorId: null,
        createdAt: now,
      },
    ];

    await ModelProviderService.create({
      isOwnDecisionModelAllowed: () => Promise.resolve(false),
      isJudgePreviewAllowed: () => Promise.resolve(false),
      repository: providers,
      projects: createProjects(),
      organizations: organizationApi(),
      credentialPolicy: new CredentialPolicy(),
      codexTokenRefresher: new CodexRefresher(),
      connectionRateLimiter: new ConnectionRateLimiter(),
      defaults,
      costs: new Costs(),
      catalog: new Catalog(),
      authorization: authorizationApi(),
      apiKeys: noApiKeys,
      translation: new Translator(),
      connectionPing: MemoryModelProviderConnectionPingChannel.create(),
      codexGatewayPing: MemoryModelProviderCodexGatewayPingChannel.create(),
      secrets: createApiFixture<SecretApi>({ getValues: async () => ({}) }),
      ids: new Ids(),
    }).upsert({ projectId: "project_1", provider: "openai", enabled: true });

    expect(defaults.configs).toHaveLength(1);
    expect(defaults.configs[0]?.config).toEqual({ DEFAULT: "customer-choice" });
  });

  it("persists a Codex token rotation through the canonical repository", async () => {
    const providers = new Providers();
    const refreshed: CodexTokenKeys = {
      CODEX_ACCESS_TOKEN: "new-access",
      CODEX_REFRESH_TOKEN: "new-refresh",
      CODEX_ID_TOKEN: "id-token",
      CODEX_ACCOUNT_ID: "account-1",
      CODEX_PLAN: "plus",
      CODEX_EMAIL: "person@example.test",
      CODEX_TOKENS_SAVED_AT: "2026-01-01T00:00:00.000Z",
    };
    providers.rows = [
      provider({
        provider: "openai_codex",
        customKeys: {
          ...refreshed,
          CODEX_ACCESS_TOKEN: "old-access",
          CODEX_TOKENS_SAVED_AT: "2020-01-01T00:00:00.000Z",
        },
      }),
    ];
    const refresher = new CodexRefresher();
    refresher.result = { status: "refreshed", tokens: refreshed };

    await expect(
      service(providers, new Catalog(), refresher).refreshCodexForGateway({
        providerRowId: "mp_1",
      }),
    ).resolves.toEqual({
      status: "refreshed",
      accessToken: "new-access",
      accountId: "account-1",
    });
    expect(providers.updates).toHaveLength(1);
    expect(providers.updates[0]?.customKeys).toEqual(refreshed);
  });

  it("does not persist a rejected Codex session", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({
        provider: "openai_codex",
        customKeys: {
          CODEX_ACCESS_TOKEN: "old-access",
          CODEX_REFRESH_TOKEN: "old-refresh",
          CODEX_ID_TOKEN: "id-token",
          CODEX_ACCOUNT_ID: "account-1",
          CODEX_PLAN: "plus",
          CODEX_EMAIL: "person@example.test",
          CODEX_TOKENS_SAVED_AT: "2020-01-01T00:00:00.000Z",
        },
      }),
    ];

    await expect(
      service(providers).refreshCodexForGateway({ providerRowId: "mp_1" }),
    ).resolves.toEqual({ status: "session_expired" });
    expect(providers.updates).toHaveLength(0);
  });

  it("reuses a token that another gateway request just refreshed", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({
        provider: "openai_codex",
        customKeys: {
          CODEX_ACCESS_TOKEN: "fresh-access",
          CODEX_REFRESH_TOKEN: "fresh-refresh",
          CODEX_ID_TOKEN: "id-token",
          CODEX_ACCOUNT_ID: "account-1",
          CODEX_PLAN: "plus",
          CODEX_EMAIL: "person@example.test",
          CODEX_TOKENS_SAVED_AT: new Date().toISOString(),
        },
      }),
    ];
    const refresher = new CodexRefresher();

    await expect(
      service(providers, new Catalog(), refresher).refreshCodexForGateway({
        providerRowId: "mp_1",
      }),
    ).resolves.toEqual({
      status: "refreshed",
      accessToken: "fresh-access",
      accountId: "account-1",
    });
    expect(refresher.calls).toBe(0);
    expect(providers.updates).toHaveLength(0);
  });

  it("does not refresh a row owned by another provider", async () => {
    const providers = new Providers();
    const refresher = new CodexRefresher();

    await expect(
      service(providers, new Catalog(), refresher).refreshCodexForGateway({
        providerRowId: "mp_1",
      }),
    ).resolves.toEqual({ status: "not_connected" });
    expect(refresher.calls).toBe(0);
    expect(providers.updates).toHaveLength(0);
  });

  it("propagates a transient Codex issuer failure without persisting tokens", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({
        provider: "openai_codex",
        customKeys: {
          CODEX_ACCESS_TOKEN: "old-access",
          CODEX_REFRESH_TOKEN: "old-refresh",
          CODEX_ID_TOKEN: "id-token",
          CODEX_ACCOUNT_ID: "account-1",
          CODEX_PLAN: "plus",
          CODEX_EMAIL: "person@example.test",
          CODEX_TOKENS_SAVED_AT: "2020-01-01T00:00:00.000Z",
        },
      }),
    ];
    const refresher = new CodexRefresher();
    const failure = new Error("issuer unavailable");
    refresher.failure = failure;

    await expect(
      service(providers, new Catalog(), refresher).refreshCodexForGateway({
        providerRowId: "mp_1",
      }),
    ).rejects.toBe(failure);
    expect(providers.updates).toHaveLength(0);
  });

  /** @scenario Assigning a provider to an org without manage permission is denied */
  it("rejects an organization-scoped create before persisting when the actor lacks that scope", async () => {
    const providers = new Providers();
    providers.rows = [];
    const authorization = new Authorization();
    authorization.canWriteResult = false;

    await expect(
      service(providers, new Catalog(), new CodexRefresher(), authorization).upsert({
        organizationId: "org_1",
        actorId: "user_1",
        provider: "openai",
        enabled: true,
        scopes: [{ scopeType: "ORGANIZATION", scopeId: "org_1" }],
      }),
    ).rejects.toMatchObject({ code: "model_provider_scope_forbidden" });
    expect(providers.created).toEqual([]);
  });

  /** @scenario Adding an unauthorized team scope to an existing provider is rejected */
  it("authorizes every old and new scope before replacing a provider scope set", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({
        scopes: [{ scopeType: "ORGANIZATION", scopeId: "org_1" }],
      }),
    ];
    const authorization = new Authorization();

    await service(providers, new Catalog(), new CodexRefresher(), authorization).upsert({
      id: "mp_1",
      projectId: "project_1",
      actorId: "user_1",
      provider: "openai",
      enabled: true,
      scopes: [{ scopeType: "PROJECT", scopeId: "project_1" }],
    });

    expect(authorization.writes).toEqual([
      { actorId: "user_1", scopeType: "ORGANIZATION", scopeId: "org_1" },
      { actorId: "user_1", scopeType: "PROJECT", scopeId: "project_1" },
    ]);
    expect(providers.rows[0]?.scopes).toEqual([{ scopeType: "PROJECT", scopeId: "project_1" }]);
  });

  /** @scenario "Advanced gateway writes require manage on every existing-row scope" */
  it("refuses an id-only advanced write when the actor cannot manage the row's own scope", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({ scopes: [{ scopeType: "ORGANIZATION", scopeId: "org_1" }], rateLimitRpm: null }),
    ];
    const authorization = new Authorization();
    authorization.canWriteResult = false;

    // No `scopes` in the write, so the only scopes to authorize are the ones
    // the stored row already carries. An advanced field must not slip past
    // the check just because the caller named no scope.
    await expect(
      service(providers, new Catalog(), new CodexRefresher(), authorization).upsert({
        id: "mp_1",
        projectId: "project_1",
        actorId: "user_1",
        provider: "openai",
        enabled: true,
        rateLimitRpm: 600,
      }),
    ).rejects.toMatchObject({
      code: "model_provider_scope_forbidden",
      meta: { requiredPermission: "organization:manage" },
    });

    expect(authorization.writes).toEqual([
      { actorId: "user_1", scopeType: "ORGANIZATION", scopeId: "org_1" },
    ]);
    expect(providers.updates).toEqual([]);
    expect(providers.rows[0]?.rateLimitRpm).toBeNull();
  });

  /** @scenario Update of a vanished id surfaces NOT_FOUND instead of silently creating */
  it("does not turn a missing id into a new provider row", async () => {
    const providers = new Providers();
    providers.rows = [];

    await expect(
      service(providers).upsert({
        id: "missing",
        projectId: "project_1",
        provider: "openai",
        enabled: true,
      }),
    ).rejects.toMatchObject({ code: "model_provider_not_found" });
    expect(providers.created).toEqual([]);
  });

  /** @scenario Deletion requires manage permission on EVERY current scope of the MP */
  it("refuses a denied delete without mutating the stored provider", async () => {
    const providers = new Providers();
    const authorization = new Authorization();
    authorization.canWriteResult = false;

    await expect(
      service(providers, new Catalog(), new CodexRefresher(), authorization).delete({
        id: "mp_1",
        projectId: "project_1",
        actorId: "user_1",
        provider: "openai",
      }),
    ).rejects.toMatchObject({ code: "model_provider_scope_forbidden" });
    expect(providers.rows).toHaveLength(1);
    expect(providers.deleted).toEqual([]);
  });

  /** @scenario A provider with unusable credentials refuses a save that brings no replacement */
  it("refuses unreadable stored credentials until a usable replacement is supplied", async () => {
    const providers = new Providers();
    providers.rows = [provider({ customKeys: null })];
    providers.storedCredentialIds.add("mp_1");
    const modelProviders = service(providers);

    await expect(
      modelProviders.upsert({
        id: "mp_1",
        projectId: "project_1",
        provider: "openai",
        enabled: true,
        customKeys: { apiKey: "••••" },
      }),
    ).rejects.toMatchObject({ code: "model_provider_credentials_unreadable" });
    expect(providers.rows[0]?.customKeys).toBeNull();

    await expect(
      modelProviders.upsert({
        id: "mp_1",
        projectId: "project_1",
        provider: "openai",
        enabled: true,
        customKeys: { apiKey: "replacement" },
      }),
    ).resolves.toBeDefined();
    expect(providers.rows[0]?.customKeys).toEqual({ apiKey: "replacement" });
  });

  it("keeps an omitted secret while accepting a replacement endpoint", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({
        customKeys: {
          apiKey: "secret",
          publicBaseUrl: "https://old.example.test",
        },
      }),
    ];

    await service(providers).upsert({
      id: "mp_1",
      projectId: "project_1",
      provider: "openai",
      enabled: true,
      customKeys: { publicBaseUrl: "https://new.example.test" },
    });

    expect(providers.rows[0]?.customKeys).toEqual({
      apiKey: "secret",
      publicBaseUrl: "https://new.example.test",
    });
  });

  /** @scenario "Testing a saved provider uses the credential already stored" */
  /** @scenario "The model provider test reads the provider's stored key" */
  /** @scenario "A test never accepts an endpoint from the caller" */
  /** @scenario "Testing an organization-scoped provider reaches its credential" */
  it("uses stored credentials for a connection check and never request-supplied values", async () => {
    const providers = new Providers();
    providers.rows = [provider({ customKeys: { apiKey: "stored-secret" } })];
    const catalog = new Catalog();
    const authorization = new Authorization();

    await service(providers, catalog, new CodexRefresher(), authorization).testConnection({
      modelProviderId: "mp_1",
      organizationId: "org_1",
      actorId: "user_1",
    });

    expect(catalog.connectionChecks).toEqual([
      { provider: "openai", customKeys: { apiKey: "stored-secret" } },
    ]);
  });

  /** @scenario "A provider we cannot check says so instead of reporting success" */
  it("passes an unchecked verdict through rather than reporting a pass", async () => {
    const providers = new Providers();
    providers.rows = [provider()];

    await expect(
      service(providers, new UncheckableCatalog(), new CodexRefresher()).testConnection({
        modelProviderId: "mp_1",
        organizationId: "org_1",
        actorId: "user_1",
      }),
    ).resolves.toEqual({ outcome: "unchecked", valid: true, reason: "no_endpoint" });
  });

  /** @scenario "Testing a provider I cannot manage is refused" */
  it("does not rate-limit a connection check that authorization rejects", async () => {
    const authorization = new Authorization();
    authorization.canWriteResult = false;
    const limiter = new ConnectionRateLimiter();

    await expect(
      service(
        new Providers(),
        new Catalog(),
        new CodexRefresher(),
        authorization,
        limiter,
      ).testConnection({
        modelProviderId: "mp_1",
        organizationId: "org_1",
        actorId: "user_1",
      }),
    ).rejects.toMatchObject({ code: "model_provider_scope_forbidden" });
    expect(limiter.calls).toBe(0);
  });

  /** @scenario "A provider row carrying no scopes is not testable" */
  it("does not test a provider row with no granted scope", async () => {
    const providers = new Providers();
    providers.rows = [provider({ scopes: [] })];
    const catalog = new Catalog();

    await expect(
      service(providers, catalog).testConnection({
        modelProviderId: "mp_1",
        organizationId: "org_1",
      }),
    ).rejects.toMatchObject({ code: "model_provider_not_found" });
    expect(catalog.connectionChecks).toEqual([]);
  });

  it("does not disclose a provider row from another organization during a connection check", async () => {
    const providers = new Providers();
    providers.rows = [provider({ organizationId: "other-organization" })];
    const catalog = new Catalog();

    await expect(
      service(providers, catalog).testConnection({
        modelProviderId: "mp_1",
        organizationId: "org_1",
      }),
    ).rejects.toMatchObject({ code: "model_provider_not_found" });
    expect(catalog.connectionChecks).toEqual([]);
  });

  it("selects the oldest matching row when visible rows have the same scope tier", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({
        id: "newer",
        createdAt: new Date("2026-01-02"),
        customModels: [{ id: "deployment", label: "Deployment", type: "chat" }],
      }),
      provider({
        id: "older",
        createdAt: new Date("2026-01-01"),
        customModels: [{ id: "deployment", label: "Deployment", type: "chat" }],
      }),
    ];

    await expect(
      service(providers).findRowServingModel({
        projectId: "project_1",
        provider: "openai",
        model: "deployment",
      }),
    ).resolves.toMatchObject({ id: "older" });
  });

  it("selects an embeddings row only when that row advertises the embedding model", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({
        id: "chat-row",
        customModels: [{ id: "gpt-5-mini", label: "Chat", type: "chat" }],
      }),
      provider({
        id: "embedding-row",
        customEmbeddingsModels: [
          { id: "text-embedding-3-small", label: "Embedding", type: "embedding" },
        ],
      }),
    ];

    await expect(
      service(providers).findRowServingModel({
        projectId: "project_1",
        provider: "openai",
        model: "text-embedding-3-small",
      }),
    ).resolves.toMatchObject({ id: "embedding-row" });
  });

  /** @scenario Preserve original extra header values when saving with masked placeholders */
  it("restores each masked header by name through the canonical save path", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({
        extraHeaders: [
          { key: "Authorization", value: "Bearer stored" },
          { key: "X-Tenant", value: "tenant-1" },
        ],
      }),
    ];

    await service(
      providers,
      new Catalog(),
      new CodexRefresher(),
      undefined,
      new ConnectionRateLimiter(),
      new HeaderCredentialPolicy(),
    ).upsert({
      id: "mp_1",
      projectId: "project_1",
      provider: "openai",
      enabled: true,
      extraHeaders: [
        { key: "Authorization", value: "••••" },
        { key: "X-Tenant", value: "••••" },
      ],
    });

    expect(providers.rows[0]?.extraHeaders).toEqual([
      { key: "Authorization", value: "Bearer stored" },
      { key: "X-Tenant", value: "tenant-1" },
    ]);
  });

  it("allows a renamed masked header to reuse only its unclaimed position", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({
        extraHeaders: [
          { key: "Authorization", value: "Bearer stored" },
          { key: "X-Tenant", value: "tenant-1" },
        ],
      }),
    ];

    await service(
      providers,
      new Catalog(),
      new CodexRefresher(),
      undefined,
      new ConnectionRateLimiter(),
      new HeaderCredentialPolicy(),
    ).upsert({
      id: "mp_1",
      projectId: "project_1",
      provider: "openai",
      enabled: true,
      extraHeaders: [
        { key: "X-Auth", value: "••••" },
        { key: "X-Tenant", value: "••••" },
      ],
    });

    expect(providers.rows[0]?.extraHeaders).toEqual([
      { key: "X-Auth", value: "Bearer stored" },
      { key: "X-Tenant", value: "tenant-1" },
    ]);
  });

  /** @scenario Preserve original extra header values when saving with masked placeholders */
  it("does not assign a claimed header secret to an unrelated masked header", async () => {
    const providers = new Providers();
    providers.rows = [
      provider({ extraHeaders: [{ key: "Authorization", value: "Bearer stored" }] }),
    ];

    await service(
      providers,
      new Catalog(),
      new CodexRefresher(),
      undefined,
      new ConnectionRateLimiter(),
      new HeaderCredentialPolicy(),
    ).upsert({
      id: "mp_1",
      projectId: "project_1",
      provider: "openai",
      enabled: true,
      extraHeaders: [
        { key: "X-New", value: "••••" },
        { key: "Authorization", value: "••••" },
      ],
    });

    expect(providers.rows[0]?.extraHeaders).toEqual([
      { key: "Authorization", value: "Bearer stored" },
    ]);
  });
});
