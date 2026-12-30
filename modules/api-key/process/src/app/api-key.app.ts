/**
 * The API-key feature's application: what its doors call. It holds the service the feature's
 * api files reach, and it is the one typed thing a transport is given.
 */
import {
  ApiKeyAdminRequiredError,
  type ApiKey,
  type ApiKeyBinding,
  type ApiKeyListEntry,
  type ApiKeyName,
  type ApiKeyProject,
  type ApiKeyTeam,
  type ApiKeyUser,
  type CreateApiKeyInput,
  type CreateHeldApiKeyInput,
  type CreateIngestionKeyInput,
  type MintAgentSandboxKeyInput,
  type MintRunKeyInput,
  type NamedApiKeyBinding,
  type UpdateApiKeyInput,
  ApiKeyApi,
  type ApiKeyBindingNames,
  type ApiKeyCredentialCheck,
  type ApiKeyDetail,
  type ApiKeyListEnrichment,
  type ApiKeyVerification,
  type ApiKeyVisibleProjects,
  type ApiKeyVisibleProjectsInput,
  type OrganizationApiKeyResolution,
  type OrganizationApiKeyResolutionInput,
  type ResolvedApiKeyCredential,
  type ApiKeyTokenResolutionInput,
  type CliKeySelection,
  type ApiKeySelectionInput,
  type RevokeApiKeyInput,
  type ApiKeyCallerReadInput,
  type CliKeyScopeSummary,
  type CliSessionKeyRevocation,
  type CliSessionRevocationCause,
  type OrganizationProvisioningRequest,
  type ProvisionedOrganization,
  apiKeyBrowserConfig,
  apiKeyServerConfig,
  docsOriginsOf,
  type ApiKeyServerConfig,
  type DocsSessionAvailability,
  type DocsSessionKeyMinted,
  type DocsSessionRevoked,
  type MintDocsSessionKeyInput,
  type MintStaffAccessKeyInput,
  type RevokeStaffAccessKeyInput,
  type RevokeSystemManagedKeyInput,
  revokeSystemManagedKeyInputSchema,
  type StaffAccessKeyMinted,
  type RevokeForSuspensionInput,
  type RevokeLegacyProjectKeysInput,
  type SuspensionKeysRevoked,
  revokeForSuspensionInputSchema,
  revokeLegacyProjectKeysInputSchema,
  type RevokeDocsSessionKeysInput,
  type BraidSignatureVerdict,
  type CreateSigningKeyInput,
  type FindSigningKeysInput,
  type IssuedSigningKey,
  type ProjectSigning,
  type RevokeSigningKeyInput,
  type RotateSigningKeyInput,
  type SigningKey,
  type VerifyBraidSignatureInput,
  apiKeyFactsInputSchema,
  type ApiKeyFacts,
  type ApiKeyFactsInput,
} from "@langwatch/api-key-contract";
import { ImpersonationCannotMintCredentialError } from "@langwatch/authorization";
import { AuthzApi, newAuthzGrantId } from "@langwatch/authz-contract";
import { ConfigParseError } from "@langwatch/config";
import { createLogger } from "@langwatch/observability";
import { OrganizationApi } from "@langwatch/organization-contract";
import { ProjectApi, type PaginatedProjects } from "@langwatch/project-contract";
import {
  apiKeyPepper,
  credentialsSecret,
  credentialsSecretPrevious,
  intoKeyPepper,
  sessionSecret,
  type ScopedSecrets,
} from "@langwatch/secrets";
import { type Instant, nowInstant } from "@langwatch/time";

import type { ApiKeyChannels } from "../channels/api-key.channels.ts";
import {
  buildDocsPlaygroundRevocationPipeline,
  type DocsPlaygroundRevocationPipeline,
} from "../eventing/docs-playground-revocation.pipeline.ts";
import type { ApiKeyRepositories } from "../repositories/api-key.repositories.ts";
import { AgentSandboxKeyService } from "../services/agent-sandbox-key.service.ts";
import { ApiKeyLegacyRefusalService } from "../services/api-key-legacy-refusal.service.ts";
import { ApiKeyLineageService } from "../services/api-key-lineage.service.ts";
import { ApiKeyTokenService } from "../services/api-key-token.service.ts";
import { ApiKeyService } from "../services/api-key.service.ts";
import { BraidSignatureVerificationService } from "../services/braid-signature-verification.service.ts";
import { DocsSessionKeyService } from "../services/docs-session-key.service.ts";
import { HeldKeyMintService } from "../services/held-key-mint.service.ts";
import { IngestionKeyMintService } from "../services/ingestion-key-mint.service.ts";
import { LegacyApiKeyGrantService } from "../services/legacy-api-key-grant.service.ts";
import { OrganizationProvisioningService } from "../services/organization-provisioning.service.ts";
import {
  ProjectProvisioningService,
  type ProjectProvisioningRequest,
  type ProvisionedProject,
  type VisibleProjectsQuery,
} from "../services/project-provisioning.service.ts";
import { RunKeyMintService } from "../services/run-key-mint.service.ts";
import { SharedKeyMintService } from "../services/shared-key-mint.service.ts";
import { SigningKeyService } from "../services/signing-key.service.ts";
import { StaffAccessKeyService } from "../services/staff-access-key.service.ts";
import type { ApiKeyOrganizationsDoorApi } from "../transport/api-key-organizations.rest.ts";
import type { ApiKeyProjectsDoorApi } from "../transport/api-key-projects.rest.ts";

/** Who performs an operation, whose membership is proved, and any operator acting as them. */
interface ApiKeyCaller {
  readonly id: string;
  readonly impersonatorId?: string | undefined;
}

type ApiKeyDependencies = Readonly<{
  authorization: typeof AuthzApi;
  organizations: typeof OrganizationApi;
  projects: typeof ProjectApi;
}>;

// Module dependencies from the process: repositories, peer APIs, the HMAC pepper's secrets.
// This list is everything the module is built from.
type ApiKeySetup = Readonly<{
  repositories: ApiKeyRepositories;
  dependencies: Readonly<{
    authorization: AuthzApi;
    organizations: OrganizationApi;
    projects: ProjectApi;
  }>;
  secrets: ScopedSecrets;
  /** Built by the container from the channel registry; the release flags braid keys sit behind. */
  channels: ApiKeyChannels;
  /** The docs origins a docs session key may be handed to (ADR-185); absent registers none. */
  config?: ApiKeyServerConfig | undefined;
}>;

/** What a key may create: the caller's own personal key, or an admin's key. */
type CreateApiKeyRequest = Readonly<{
  organizationId: string;
  name: string;
  description?: string | undefined;
  expiresAt?: CreateApiKeyInput["expiresAt"];
  permissionMode: string;
  keyType: "personal" | "service";
  assignedToUserId?: string | undefined;
  permissions?: CreateApiKeyInput["permissions"];
  bindings: CreateApiKeyInput["bindings"];
}>;

type UpdateApiKeyRequest = Readonly<{
  organizationId: string;
  apiKeyId: string;
  name?: string | undefined;
  description?: string | null | undefined;
  permissionMode?: UpdateApiKeyInput["permissionMode"];
  permissions?: UpdateApiKeyInput["permissions"];
  bindings?: UpdateApiKeyInput["bindings"];
}>;

function scopeNames(
  scopeType: string,
  names: {
    orgName: Map<string, string>;
    teamName: Map<string, string>;
    projectName: Map<string, string>;
  },
): Map<string, string> {
  if (scopeType === "ORGANIZATION") return names.orgName;
  if (scopeType === "TEAM") return names.teamName;
  return names.projectName;
}

/**
 * The first pepper the chain answers; none refuses the boot rather than hashing under "".
 * The previous credentials secret verifies old hashes only while the pepper follows
 * CREDENTIALS_SECRET: a dedicated API_KEY_PEPPER does not move when that secret rotates.
 */
async function apiKeyPeppers(
  secrets: ScopedSecrets,
): Promise<{ pepper: string; previousPepper: string | undefined }> {
  const answered = await intoKeyPepper(secrets, (chosen, fromApiKeyPepper) =>
    secrets.into(ApiKeyModule.secrets.pepperPrevious, (previous) => ({
      pepper: chosen,
      previousPepper: fromApiKeyPepper ? void 0 : previous || void 0,
    })),
  );
  if (answered.pepper === void 0) {
    throw new ConfigParseError([
      "api-key.pepper ← API_KEY_PEPPER, CREDENTIALS_SECRET or NEXTAUTH_SECRET: none is set",
    ]);
  }
  return { pepper: answered.pepper, previousPepper: answered.previousPepper };
}

export class ApiKeyModule implements ApiKeyApi, ApiKeyProjectsDoorApi, ApiKeyOrganizationsDoorApi {
  static readonly contract = ApiKeyApi;
  static readonly config = apiKeyServerConfig;
  static readonly publicConfig = apiKeyBrowserConfig.project;
  static readonly dependencies: ApiKeyDependencies = {
    authorization: AuthzApi,
    organizations: OrganizationApi,
    projects: ProjectApi,
  };

  /** Main's pepper chain, first set wins: API_KEY_PEPPER, CREDENTIALS_SECRET, NEXTAUTH_SECRET. */
  static readonly secrets = {
    pepper: apiKeyPepper,
    pepperFallback: credentialsSecret,
    pepperLastFallback: sessionSecret,
    /** Verifies keys hashed before a CREDENTIALS_SECRET rotation; each re-hashes on next use. */
    pepperPrevious: credentialsSecretPrevious,
  } as const;

  static async create(setup: ApiKeySetup): Promise<ApiKeyModule> {
    const { pepper, previousPepper } = await apiKeyPeppers(setup.secrets);
    const authorization = setup.dependencies.authorization;
    const service = ApiKeyService.create({
      repository: setup.repositories.apiKeys,
      answers: setup.repositories.answers,
      authz: authorization,
      grants: authorization,
      organizations: setup.dependencies.organizations,
      projects: setup.dependencies.projects,
      bindingIds: { generateBindingId: newAuthzGrantId },
      legacyGrants: LegacyApiKeyGrantService.create({
        authz: authorization,
        grants: authorization,
        // The peer's own grant id, asked for rather than reimplemented: a
        // second copy that drifted would write bindings the revocation
        // queries never find.
        resolveBindingId: (input) => authorization.resolveGrantId(input),
        diagnostics: createLogger("langwatch:api-key"),
      }),
      tokens: ApiKeyTokenService.create(pepper, previousPepper),
    });
    const sharedKeys = SharedKeyMintService.create({
      apiKeys: service,
      keys: setup.repositories.apiKeys,
    });
    const runKeys = RunKeyMintService.create({
      sharedKeys,
      authz: authorization,
      held: setup.repositories.runKeys,
    });
    const heldKeys = HeldKeyMintService.create({
      sharedKeys,
      keys: setup.repositories.apiKeys,
      held: setup.repositories.heldKeys,
    });
    const sandboxKeys = AgentSandboxKeyService.create({
      apiKeys: service,
      authz: authorization,
      projects: setup.dependencies.projects,
      held: setup.repositories.sandboxKeys,
    });

    const docsSessionKeys = DocsSessionKeyService.create({
      apiKeys: service,
      lifecycle: service,
      repository: setup.repositories.apiKeys,
      authz: authorization,
      organizations: setup.dependencies.organizations,
      projects: setup.dependencies.projects,
      docsOrigins: docsOriginsOf(setup.config),
    });
    const staffAccessKeys = StaffAccessKeyService.create({
      apiKeys: service,
      lifecycle: service,
      repository: setup.repositories.apiKeys,
    });
    const ingestionKeys = IngestionKeyMintService.create({ apiKeys: service });
    const provisioning = ProjectProvisioningService.create({
      apiKeys: service,
      organizations: setup.dependencies.organizations,
      projects: setup.dependencies.projects,
      lineages: ApiKeyLineageService.create({
        repository: setup.repositories.apiKeys,
        authz: authorization,
        now: nowInstant,
      }),
    });
    const organizationProvisioning = OrganizationProvisioningService.create({
      apiKeys: service,
      organizations: setup.dependencies.organizations,
    });

    const braidSignatures = BraidSignatureVerificationService.create({
      keys: setup.repositories.signingKeys,
      usage: setup.repositories.signingKeyUsage,
    });
    const signingKeys = SigningKeyService.create({
      keys: setup.repositories.signingKeys,
      usage: setup.repositories.signingKeyUsage,
      projects: setup.dependencies.projects,
      flags: setup.channels.flags,
      settings: setup.dependencies.authorization,
      braidSignatures,
    });

    return new ApiKeyModule({
      service,
      signingKeys,
      braidSignatures,
      authorization,
      runKeys,
      heldKeys,
      sandboxKeys,
      docsSessionKeys,
      staffAccessKeys,
      ingestionKeys,
      provisioning,
      organizationProvisioning,
      legacyRefusals: ApiKeyLegacyRefusalService.create({
        projects: setup.dependencies.projects,
      }),
    });
  }

  private constructor(deps: {
    service: ApiKeyService;
    signingKeys: SigningKeyService;
    braidSignatures: BraidSignatureVerificationService;
    authorization: AuthzApi;
    runKeys: RunKeyMintService;
    heldKeys: HeldKeyMintService;
    sandboxKeys: AgentSandboxKeyService;
    docsSessionKeys: DocsSessionKeyService;
    staffAccessKeys: StaffAccessKeyService;
    ingestionKeys: IngestionKeyMintService;
    provisioning: ProjectProvisioningService;
    organizationProvisioning: OrganizationProvisioningService;
    legacyRefusals: ApiKeyLegacyRefusalService;
  }) {
    this.#service = deps.service;
    this.#signingKeys = deps.signingKeys;
    this.#braidSignatures = deps.braidSignatures;
    this.#authorization = deps.authorization;
    this.#runKeys = deps.runKeys;
    this.#heldKeys = deps.heldKeys;
    this.#sandboxKeys = deps.sandboxKeys;
    this.#docsSessionKeys = deps.docsSessionKeys;
    this.#staffAccessKeys = deps.staffAccessKeys;
    this.#ingestionKeys = deps.ingestionKeys;
    this.#provisioning = deps.provisioning;
    this.#organizationProvisioning = deps.organizationProvisioning;
    this.#legacyRefusals = deps.legacyRefusals;
  }

  readonly #service: ApiKeyService;
  readonly #signingKeys: SigningKeyService;
  readonly #braidSignatures: BraidSignatureVerificationService;
  readonly #authorization: AuthzApi;
  readonly #runKeys: RunKeyMintService;
  readonly #heldKeys: HeldKeyMintService;
  readonly #sandboxKeys: AgentSandboxKeyService;
  readonly #docsSessionKeys: DocsSessionKeyService;
  readonly #staffAccessKeys: StaffAccessKeyService;
  readonly #ingestionKeys: IngestionKeyMintService;
  readonly #provisioning: ProjectProvisioningService;
  readonly #organizationProvisioning: OrganizationProvisioningService;
  readonly #legacyRefusals: ApiKeyLegacyRefusalService;

  /**
   * The service itself, for the one thing this application deliberately is not about: turning a
   * credential on the wire into a caller. Everything below is the MANAGEMENT surface — a
   * signed-in member listing, minting and retiring keys in an organization they belong to.
   */
  async create(input: CreateApiKeyInput): Promise<{ token: string; apiKey: ApiKey }> {
    return this.#service.create(input);
  }
  async createHeld(
    input: CreateHeldApiKeyInput,
  ): Promise<{ token: string; apiKeyId: string; created: boolean }> {
    return this.#heldKeys.createHeld(input);
  }
  async releaseHeld(input: { organizationId: string; holdKey: string }): Promise<void> {
    return this.#heldKeys.release(input);
  }
  async update(input: UpdateApiKeyInput): Promise<ApiKey> {
    return this.#service.update(input);
  }
  async updateAsCaller(input: UpdateApiKeyInput): Promise<ApiKey> {
    return this.#service.updateAsCaller(input);
  }
  async findVerifiedToken(input: { token: string }): Promise<ApiKeyVerification | null> {
    return this.#service.findVerifiedToken(input);
  }
  async findResolvedToken(
    input: ApiKeyTokenResolutionInput,
  ): Promise<ResolvedApiKeyCredential | null> {
    return this.#service.findResolvedToken(input);
  }
  createIngestionKey(input: CreateIngestionKeyInput): Promise<{ token: string; apiKey: ApiKey }> {
    return this.#ingestionKeys.createIngestionKey(input);
  }
  mintRunKey(input: MintRunKeyInput): Promise<string> {
    return this.#runKeys.mintRunKey(input);
  }
  mintAgentSandboxKey(input: MintAgentSandboxKeyInput): Promise<string> {
    return this.#sandboxKeys.mintAgentSandboxKey(input);
  }
  mintDocsSessionKey(input: MintDocsSessionKeyInput): Promise<DocsSessionKeyMinted> {
    return this.#docsSessionKeys.mint(input);
  }
  getDocsSessionAvailability(input: { projectId: string }): Promise<DocsSessionAvailability> {
    return this.#docsSessionKeys.availability(input);
  }
  revokeDocsSessionKeys(input: RevokeDocsSessionKeysInput): Promise<DocsSessionRevoked> {
    return this.#docsSessionKeys.revoke(input);
  }
  mintStaffAccessKey(input: MintStaffAccessKeyInput): Promise<StaffAccessKeyMinted> {
    return this.#staffAccessKeys.mint(input);
  }
  revokeStaffAccessKey(input: RevokeStaffAccessKeyInput): Promise<void> {
    return this.#staffAccessKeys.revoke(input);
  }
  revokeSystemManagedKey(input: RevokeSystemManagedKeyInput): Promise<boolean> {
    const { apiKeyId, organizationId } = revokeSystemManagedKeyInputSchema.parse(input);
    return this.#service.revokeSystemManaged({
      id: apiKeyId,
      organizationId,
      callerUserId: null,
      cause: "user",
    });
  }
  revokeForSuspension(input: RevokeForSuspensionInput): Promise<SuspensionKeysRevoked> {
    return this.#service.revokeForSuspension(revokeForSuspensionInputSchema.parse(input));
  }
  revokeLegacyProjectKeys(input: RevokeLegacyProjectKeysInput): Promise<SuspensionKeysRevoked> {
    return this.#service.revokeLegacyProjectKeys(revokeLegacyProjectKeysInputSchema.parse(input));
  }
  /** Revokes an organisation's docs session keys once it turns the playground session off. */
  docsPlaygroundRevocationPipeline(): DocsPlaygroundRevocationPipeline {
    return buildDocsPlaygroundRevocationPipeline({ docsSessionKeys: this.#docsSessionKeys });
  }
  async resolveOrganizationToken(
    input: OrganizationApiKeyResolutionInput,
  ): Promise<OrganizationApiKeyResolution> {
    return this.#service.resolveOrganizationToken(input);
  }
  async resolveVisibleProjects(input: ApiKeyVisibleProjectsInput): Promise<ApiKeyVisibleProjects> {
    return this.#service.resolveVisibleProjects(input);
  }

  listVisibleProjects(input: VisibleProjectsQuery): Promise<PaginatedProjects> {
    return this.#provisioning.listVisibleProjects(input);
  }

  provisionProject(input: ProjectProvisioningRequest): Promise<ProvisionedProject> {
    return this.#provisioning.provisionProject(input);
  }
  provisionOrganization(input: OrganizationProvisioningRequest): Promise<ProvisionedOrganization> {
    return this.#organizationProvisioning.provisionOrganization(input);
  }

  markUsed(input: { id: string }): void {
    this.#service.markUsed(input);
  }
  recordLegacyKeyRefusal(input: { projectId: string }): Promise<void> {
    return this.#legacyRefusals.record(input);
  }
  async list(input: { userId: string; organizationId: string }): Promise<ApiKey[]> {
    return this.#service.list(input);
  }
  async listAll(input: { organizationId: string }): Promise<ApiKey[]> {
    return this.#service.listAll(input);
  }
  async findKeyFactsForOrganization(input: ApiKeyFactsInput): Promise<ApiKeyFacts[]> {
    return this.#service.findKeyFactsForOrganization(apiKeyFactsInputSchema.parse(input));
  }
  async listForCaller(input: ApiKeyCredentialCheck): Promise<ApiKey[]> {
    return this.#service.listForCaller(input);
  }
  async revoke(input: RevokeApiKeyInput): Promise<ApiKey> {
    return this.#service.revoke(input);
  }
  async ensureCallerIsOrgMember(input: { userId: string; organizationId: string }): Promise<void> {
    return this.#service.ensureCallerIsOrgMember(input);
  }
  async assertSelectionWithinCeiling(input: ApiKeySelectionInput): Promise<void> {
    return this.#service.assertSelectionWithinCeiling(input);
  }
  async isOrgAdmin(input: { userId: string; organizationId: string }): Promise<boolean> {
    return this.#service.isOrgAdmin(input);
  }
  async isOrgAdminApiKey(input: { apiKeyId: string; organizationId: string }): Promise<boolean> {
    return this.#service.isOrgAdminApiKey(input);
  }
  /**
   * The question a management door asks about the credential in front of it,
   * rather than about a member: the key's own ceiling caps the answer, so a
   * narrowed key cannot borrow the reach of whoever created it.
   */
  async credentialCanManageOrganization(input: ApiKeyCredentialCheck): Promise<boolean> {
    return this.#authorization.hasApiKeyPermission({
      apiKeyId: input.apiKeyId,
      userId: input.userId,
      organizationId: input.organizationId,
      scope: { type: "org", id: input.organizationId },
      permission: "organization:manage",
    });
  }
  async findById(input: { id: string }): Promise<ApiKey | null> {
    return this.#service.findById(input);
  }
  async getByIdForCaller(input: ApiKeyCallerReadInput): Promise<ApiKeyDetail> {
    return this.#service.getByIdForCaller(input);
  }
  async findNameByIdInOrg(input: {
    id: string;
    organizationId: string;
  }): Promise<ApiKeyName | null> {
    return this.#service.findNameByIdInOrg(input);
  }
  async getUserBindings(input: {
    userId: string;
    organizationId: string;
  }): Promise<ApiKeyBinding[]> {
    return this.#service.getUserBindings(input);
  }
  async getOrgProjects(input: { organizationId: string }): Promise<ApiKeyProject[]> {
    return this.#service.getOrgProjects(input);
  }
  async getOrgTeams(input: { organizationId: string }): Promise<ApiKeyTeam[]> {
    return this.#service.getOrgTeams(input);
  }
  async getOrgMembers(input: { organizationId: string }): Promise<ApiKeyUser[]> {
    return this.#service.getOrgMembers(input);
  }
  async findIngestionKey(input: {
    organizationId: string;
    projectId: string;
    sourceType: string;
  }): Promise<ApiKey | null> {
    return this.#service.findIngestionKey(input);
  }
  async listIngestionKeysForProject(input: {
    organizationId: string;
    projectId: string;
  }): Promise<ApiKey[]> {
    return this.#service.listIngestionKeysForProject(input);
  }
  async findByLookupId(input: { lookupId: string }): Promise<ApiKey | null> {
    return this.#service.findByLookupId(input);
  }
  async findIngestionKeysForUser(input: {
    organizationId: string;
    userId: string;
  }): Promise<ApiKey[]> {
    return this.#service.findIngestionKeysForUser(input);
  }
  async validateCliSelection(input: {
    userId: string;
    organizationId: string;
    selection: CliKeySelection;
  }): Promise<CliKeySelection> {
    return this.#service.validateCliSelection(input);
  }
  async findDefaultCliSelection(input: {
    userId: string;
    organizationId: string;
  }): Promise<CliKeySelection | null> {
    return this.#service.findDefaultCliSelection(input);
  }
  async mintCliLoginKey(input: {
    userId: string;
    organizationId: string;
    deviceLabel: string;
    selection: CliKeySelection;
    sessionStartedAtMs?: number;
    maxSessionDurationDays?: number;
    refreshWindowMs?: number;
    followsOwner?: boolean;
  }): Promise<{ token: string; apiKeyId: string; scope: CliKeyScopeSummary }> {
    return this.#service.mintCliLoginKey(input);
  }
  async revokeCliLoginKeysForDevice(input: {
    userId: string;
    organizationId: string;
    deviceLabel: string;
    exceptApiKeyId?: string;
    createdBefore?: Instant;
  }): Promise<void> {
    return this.#service.revokeCliLoginKeysForDevice(input);
  }
  async extendCliLoginKeyExpiry(input: {
    apiKeyId: string;
    userId: string;
    organizationId: string;
    sessionStartedAtMs: number;
    maxSessionDurationDays: number;
    refreshWindowMs: number;
  }): Promise<void> {
    return this.#service.extendCliLoginKeyExpiry(input);
  }
  async revokeCliSessionKey(input: {
    apiKeyId: string;
    userId: string;
    organizationId: string;
    cause?: CliSessionRevocationCause;
  }): Promise<CliSessionKeyRevocation> {
    return this.#service.revokeCliSessionKey(input);
  }
  async applySessionCeiling(input: {
    organizationId: string;
    maxSessionDurationDays: number;
  }): Promise<number> {
    return this.#service.applySessionCeiling(input);
  }
  async revokeCliLoginKeyForLogout(input: {
    apiKeyId: string;
    userId: string;
    organizationId: string;
  }): Promise<void> {
    return this.#service.revokeCliLoginKeyForLogout(input);
  }
  async enrichBindingsWithNames(input: {
    bindings: ApiKeyBinding[];
    organizationId?: string;
  }): Promise<ApiKeyBindingNames> {
    return this.#service.enrichBindingsWithNames(input);
  }
  async enrichApiKeyList(input: { apiKeys: ApiKey[] }): Promise<ApiKeyListEnrichment> {
    return this.#service.enrichApiKeyList(input);
  }

  /**
   * The caller's own bindings in one organization, each with its scope named. Bindings on
   * archived projects are dropped: the drawers mirror this list to cap what a new key may be
   * given, and a scope that no longer exists is not something a key should be able to name.
   */
  async listCallerBindings(
    input: Readonly<{ organizationId: string }>,
    by: ApiKeyCaller,
  ): Promise<NamedApiKeyBinding[]> {
    await this.#ensureMember(input.organizationId, by);
    const bindings = await this.#service.getUserBindings({
      userId: by.id,
      organizationId: input.organizationId,
    });

    const { orgName, teamName, activeProjectIds, projectName, customRoleName } =
      await this.#service.enrichBindingsWithNames({
        bindings,
        organizationId: input.organizationId,
      });

    return bindings
      .filter((b) => b.scopeType !== "PROJECT" || activeProjectIds.has(b.scopeId))
      .map((b) => ({
        ...b,
        scopeName:
          scopeNames(b.scopeType, { orgName, teamName, projectName }).get(b.scopeId) ?? null,
        customRoleName: b.customRoleId ? (customRoleName.get(b.customRoleId) ?? null) : null,
      }));
  }

  /**
   * What a restricted key's permission rows may offer, read off the mint's own resolver so a
   * group grant counts. Another owner's ceiling is asked only by an organization admin, the
   * one who may assign a key to someone else; anyone else is answered for themselves.
   */
  async listGrantablePermissions(
    input: Readonly<{
      organizationId: string;
      scopes: { scopeType: "ORGANIZATION" | "TEAM" | "PROJECT"; scopeId: string }[];
      ownerUserId?: string;
    }>,
    by: ApiKeyCaller,
  ): Promise<string[]> {
    await this.#ensureMember(input.organizationId, by);
    const ownerUserId = input.ownerUserId ?? by.id;
    if (ownerUserId !== by.id && !(await this.#isOrganizationAdmin(input.organizationId, by))) {
      throw new ApiKeyAdminRequiredError("assign-to-another-user");
    }

    return this.#service.grantablePermissions({
      principal: { type: "user", id: ownerUserId },
      organizationId: input.organizationId,
      scopes: input.scopes,
    });
  }

  /**
   * One key id resolved to a display name, for a caller who already has the id. Answers null
   * identically for an id that does not exist and one that belongs to another organization, so
   * it cannot be used to enumerate.
   */
  async findKeyName(
    input: Readonly<{ organizationId: string; apiKeyId: string }>,
    by: ApiKeyCaller,
  ): Promise<ApiKeyName | null> {
    await this.#ensureMember(input.organizationId, by);
    return this.#service.findNameByIdInOrg({
      id: input.apiKeyId,
      organizationId: input.organizationId,
    });
  }

  /**
   * The organization's keys for an admin, the caller's own for everyone else. Never the secret:
   * a key is identified by the first five characters of its lookup id, which is enough to
   * recognise one and not enough to use it.
   */
  async listKeys(
    input: Readonly<{ organizationId: string }>,
    by: ApiKeyCaller,
  ): Promise<ApiKeyListEntry[]> {
    await this.#ensureMember(input.organizationId, by);
    const callerIsAdmin = await this.#isOrganizationAdmin(input.organizationId, by);

    const apiKeys = callerIsAdmin
      ? await this.#service.listAll({ organizationId: input.organizationId })
      : await this.#service.list({
          userId: by.id,
          organizationId: input.organizationId,
        });

    const allBindings = apiKeys.flatMap((k) => k.grants);
    // A key row renders the scope's NAME — "Acme" and "Checkout", not two
    // opaque ids — so the scope half of the enrichment is read alongside the
    // custom-role half. Both come from the one call.
    const { orgName, teamName, projectName, customRoleName, customRoles } =
      await this.#service.enrichBindingsWithNames({
        organizationId: input.organizationId,
        bindings: allBindings.map((rb): ApiKeyBinding => ({
          id: rb.id,
          role: rb.role,
          customRoleId: rb.customRoleId ?? null,
          scopeType: rb.scopeType,
          scopeId: rb.scopeId,
        })),
      });

    const customRolePermissions = new Map(
      customRoles.map((r) => [r.id, Array.isArray(r.permissions) ? r.permissions : []]),
    );

    const { users } = await this.#service.enrichApiKeyList({ apiKeys });
    const userName = new Map(users.map((u) => [u.id, u.name ?? u.email]));
    const userEmail = new Map(users.map((u) => [u.id, u.email]));

    return apiKeys.map((apiKey) => ({
      id: apiKey.id,
      lookupIdPrefix: apiKey.lookupId.slice(0, 5),
      name: apiKey.name,
      description: apiKey.description,
      permissionMode: apiKey.permissionMode,
      userId: apiKey.userId,
      userName: apiKey.userId ? (userName.get(apiKey.userId) ?? null) : null,
      userEmail: apiKey.userId ? (userEmail.get(apiKey.userId) ?? null) : null,
      createdByUserId: apiKey.createdByUserId,
      createdByUserName: apiKey.createdByUserId
        ? (userName.get(apiKey.createdByUserId) ?? null)
        : null,
      createdAt: apiKey.createdAt,
      expiresAt: apiKey.expiresAt,
      lastUsedAt: apiKey.lastUsedAt,
      revokedAt: apiKey.revokedAt,
      // Non-null marks this as an ingestion key (project-scoped, ingest-only
      // write credential the `langwatch <tool>` CLI mints). null = regular
      // personal / service key. Drives the API Keys page section split.
      ingestSourceType: apiKey.ingestSourceType,
      ingestionTemplateId: apiKey.ingestionTemplateId,
      // Human label of the CLI device session that minted this ingestion key
      // ("Sam's MacBook Pro"); null for keys without device provenance.
      createdByDeviceLabel: apiKey.createdByDeviceLabel,
      // The CLI login key of the session that minted this ingestion key, so a
      // key with no label of its own can still be shown against the machine
      // it came from. Null for keys minted outside a CLI session.
      parentApiKeyId: apiKey.parentApiKeyId ?? null,
      grants: apiKey.grants.map((rb) => ({
        id: rb.id,
        role: rb.role,
        customRoleId: rb.customRoleId ?? null,
        customRoleName: rb.customRoleId ? (customRoleName.get(rb.customRoleId) ?? null) : null,
        customRolePermissions: rb.customRoleId
          ? (customRolePermissions.get(rb.customRoleId) ?? null)
          : null,
        scopeType: rb.scopeType,
        scopeId: rb.scopeId,
        scopeName:
          scopeNames(rb.scopeType, { orgName, teamName, projectName }).get(rb.scopeId) ?? null,
      })),
    }));
  }

  /**
   * Mints a key and hands back its plaintext token — once, here, and nowhere else. Nothing
   * stores it and no read returns it, so a caller who loses it revokes and mints again.
   */
  async createKey(
    input: CreateApiKeyRequest,
    by: ApiKeyCaller,
  ): Promise<{ token: string; apiKey: ApiKey; assignedToUserId: string | null }> {
    // An operator acting as a member holds no grant to issue credentials as them.
    if (by.impersonatorId) {
      throw new ImpersonationCannotMintCredentialError();
    }
    await this.#ensureMember(input.organizationId, by);
    const isService = input.keyType === "service";
    const assignedToAnother = Boolean(input.assignedToUserId) && input.assignedToUserId !== by.id;
    const privilegedMint = isService || assignedToAnother;

    if (privilegedMint && !(await this.#isOrganizationAdmin(input.organizationId, by))) {
      throw new ApiKeyAdminRequiredError(
        isService ? "create-service-key" : "assign-to-another-user",
      );
    }

    const assignedToUserId = isService ? null : (input.assignedToUserId ?? by.id);
    const { token, apiKey } = await this.#service.create({
      name: input.name,
      description: input.description,
      userId: assignedToUserId,
      createdByUserId: by.id,
      organizationId: input.organizationId,
      expiresAt: input.expiresAt,
      permissionMode: input.permissionMode,
      permissions: input.permissions,
      bindings: input.bindings,
    });

    return { token, apiKey, assignedToUserId };
  }

  /** Rewrites a key's name, description, permissions and bindings. */
  async updateKey(input: UpdateApiKeyRequest, by: ApiKeyCaller): Promise<ApiKey> {
    await this.#ensureMember(input.organizationId, by);
    const callerIsAdmin = await this.#isOrganizationAdmin(input.organizationId, by);

    return this.#service.update({
      id: input.apiKeyId,
      callerUserId: by.id,
      callerIsAdmin,
      organizationId: input.organizationId,
      name: input.name,
      description: input.description,
      permissionMode: input.permissionMode,
      permissions: input.permissions,
      bindings: input.bindings,
    });
  }

  /** Retires a key. An admin may retire anyone's; everyone else their own. */
  async revokeKey(
    input: Readonly<{ organizationId: string; apiKeyId: string }>,
    by: ApiKeyCaller,
  ): Promise<void> {
    await this.#ensureMember(input.organizationId, by);
    const callerIsAdmin = await this.#isOrganizationAdmin(input.organizationId, by);

    await this.#service.revoke({
      id: input.apiKeyId,
      callerUserId: by.id,
      callerIsAdmin,
      organizationId: input.organizationId,
    });
  }

  /**
   * A new secret for one key, answered once; the old one is refused at once. The same caller rule
   * as revoke, and like a mint an operator acting as a member may not do it.
   */
  async rotateKey(
    input: Readonly<{ organizationId: string; apiKeyId: string }>,
    by: ApiKeyCaller,
  ): Promise<{ token: string; apiKey: ApiKey }> {
    if (by.impersonatorId) {
      throw new ImpersonationCannotMintCredentialError();
    }
    await this.#ensureMember(input.organizationId, by);
    const callerIsAdmin = await this.#isOrganizationAdmin(input.organizationId, by);

    return this.#service.rotate({
      id: input.apiKeyId,
      callerUserId: by.id,
      callerIsAdmin,
      organizationId: input.organizationId,
    });
  }

  /** The organization's projects, for the restricted-permission picker. */
  async listOrganizationProjects(
    input: Readonly<{ organizationId: string }>,
    by: ApiKeyCaller,
  ): Promise<ApiKeyProject[]> {
    await this.#ensureMember(input.organizationId, by);
    return this.#service.getOrgProjects({ organizationId: input.organizationId });
  }

  /** The organization's teams, for the scope picker. */
  async listOrganizationTeams(
    input: Readonly<{ organizationId: string }>,
    by: ApiKeyCaller,
  ): Promise<ApiKeyTeam[]> {
    await this.#ensureMember(input.organizationId, by);
    return this.#service.getOrgTeams({ organizationId: input.organizationId });
  }

  /**
   * The organization's members, for assigning a key to one of them. Empty for a non-admin
   * rather than refused: only an admin can assign a key to somebody else, so a non-admin has
   * nobody to pick from and the picker is simply not offered.
   */
  async listOrganizationMembers(
    input: Readonly<{ organizationId: string }>,
    by: ApiKeyCaller,
  ): Promise<ApiKeyUser[]> {
    await this.#ensureMember(input.organizationId, by);
    if (!(await this.#isOrganizationAdmin(input.organizationId, by))) return [];
    return this.#service.getOrgMembers({ organizationId: input.organizationId });
  }

  async findSigningKeys(input: FindSigningKeysInput): Promise<SigningKey[]> {
    return this.#signingKeys.find(input);
  }

  async findProjectSigning(input: FindSigningKeysInput): Promise<ProjectSigning> {
    return this.#signingKeys.findProjectSigning(input);
  }

  async createSigningKey(input: CreateSigningKeyInput): Promise<IssuedSigningKey> {
    return this.#signingKeys.create(input);
  }

  async rotateSigningKey(input: RotateSigningKeyInput): Promise<IssuedSigningKey> {
    return this.#signingKeys.rotate(input);
  }

  async revokeSigningKey(input: RevokeSigningKeyInput): Promise<SigningKey> {
    return this.#signingKeys.revoke(input);
  }

  async verifyBraidSignature(input: VerifyBraidSignatureInput): Promise<BraidSignatureVerdict> {
    return this.#braidSignatures.verify(input);
  }

  #ensureMember(organizationId: string, by: ApiKeyCaller): Promise<void> {
    return this.#service.ensureCallerIsOrgMember({
      userId: by.id,
      organizationId,
    });
  }

  #isOrganizationAdmin(organizationId: string, by: ApiKeyCaller): Promise<boolean> {
    return this.#service.isOrgAdmin({ userId: by.id, organizationId });
  }
}
