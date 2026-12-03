import {
  ApiKeyNotFoundError,
  ApiKeyNotOwnedError,
  type ApiKey,
  type ApiKeyBinding,
  type ApiKeyBindingNames,
  type ApiKeyCredentialCheck,
  type ApiKeyDetail,
  type ApiKeyFacts,
  type ApiKeyListEnrichment,
  type ApiKeyName,
  type ApiKeyProject,
  type ApiKeyVerification,
  type ApiKeyScope,
  type ApiKeyTeam,
  type ApiKeyUser,
  type ApiKeyVisibleProjects,
  type CliKeyScopeSummary,
  type CliKeySelection,
  type CreateApiKeyInput,
  type OrganizationApiKeyResolution,
  type ResolvedApiKeyCredential,
  type RevokeApiKeyInput,
  type RevokeForSuspensionInput,
  type RevokeLegacyProjectKeysInput,
  type RotateApiKeyInput,
  type SuspensionKeysRevoked,
  type UpdateApiKeyInput,
  type CliSessionKeyRevocation,
  type CliSessionRevocationCause,
} from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { Instant } from "@langwatch/time";

import type { ApiKeyAnswerCacheRepository } from "../repositories/api-key-answer-cache.repository.ts";
import type { ApiKeyRepository } from "../repositories/api-key.repository.ts";
import { ApiKeyCatalogService } from "./api-key-catalog.service.ts";
import { ApiKeyCliService } from "./api-key-cli.service.ts";
import { ApiKeyEnrichmentService } from "./api-key-enrichment.service.ts";
import { ApiKeyGrantPolicyService } from "./api-key-grant-policy.service.ts";
import { ApiKeyLastUsedService } from "./api-key-last-used.service.ts";
import { ApiKeyLegacySuspensionService } from "./api-key-legacy-suspension.service.ts";
import { ApiKeyLifecycleService, type DisabledApiKey } from "./api-key-lifecycle.service.ts";
import { ApiKeyRotationService } from "./api-key-rotation.service.ts";
import { ApiKeyTokenResolutionService } from "./api-key-token-resolution.service.ts";
import type { ApiKeyTokenService } from "./api-key-token.service.ts";
import { ApiKeyVisibilityService } from "./api-key-visibility.service.ts";
import type { LegacyApiKeyGrantService } from "./legacy-api-key-grant.service.ts";
import { RevokedSystemKeyGrantSweepService } from "./revoked-system-key-grant-sweep.service.ts";

/** Mints the AuthZ binding id an API-key grant is written under. */
export interface ApiKeyGrantId {
  generateBindingId(): string;
}

export type ApiKeyDependencies = {
  authz: AuthzApi;
  grants: AuthzApi;
  organizations: OrganizationApi;
  projects: ProjectApi;
  bindingIds: ApiKeyGrantId;
  legacyGrants: Pick<LegacyApiKeyGrantService, "mint">;
  tokens: ApiKeyTokenService;
};

/** The only public capability for API credentials; ApiKeyModule adapts it to the contract API. */
export class ApiKeyService {
  private readonly policy: ApiKeyGrantPolicyService;
  private readonly catalog: ApiKeyCatalogService;
  private readonly lifecycle: ApiKeyLifecycleService;
  private readonly legacySuspension: ApiKeyLegacySuspensionService;
  private readonly rotation: ApiKeyRotationService;
  private readonly tokens: ApiKeyTokenResolutionService;
  private readonly visibility: ApiKeyVisibilityService;
  private readonly cli: ApiKeyCliService;
  private readonly enrichment: ApiKeyEnrichmentService;
  private readonly lastUsed: ApiKeyLastUsedService;
  private readonly revokedGrants: RevokedSystemKeyGrantSweepService;

  static create(
    options: ApiKeyDependencies & {
      repository: ApiKeyRepository;
      answers: ApiKeyAnswerCacheRepository;
    },
  ): ApiKeyService {
    return new ApiKeyService(options.repository, options);
  }

  private constructor(
    repository: ApiKeyRepository,
    options: ApiKeyDependencies & { answers: ApiKeyAnswerCacheRepository },
  ) {
    const dependencies = { repository, ...options };
    this.policy = ApiKeyGrantPolicyService.create(dependencies);
    this.catalog = ApiKeyCatalogService.create(dependencies);
    this.tokens = ApiKeyTokenResolutionService.create(dependencies);
    this.lifecycle = ApiKeyLifecycleService.create(dependencies, this.policy, this.tokens);
    this.legacySuspension = ApiKeyLegacySuspensionService.create({
      ...options,
      resolution: this.tokens,
    });
    this.rotation = ApiKeyRotationService.create({
      repository,
      authz: options.authz,
      tokens: options.tokens,
      answers: this.tokens,
    });
    this.visibility = ApiKeyVisibilityService.create(dependencies);
    this.cli = ApiKeyCliService.create(dependencies, this.policy, this.lifecycle);
    this.enrichment = ApiKeyEnrichmentService.create(dependencies, this.catalog);
    this.lastUsed = ApiKeyLastUsedService.create({ repository });
    this.revokedGrants = RevokedSystemKeyGrantSweepService.create({
      repository,
      grants: options.grants,
    });
  }

  async create(input: CreateApiKeyInput): Promise<{ token: string; apiKey: ApiKey }> {
    return this.lifecycle.create(input);
  }

  /** `create` in two halves, for a caller that retries the grant of the key it already wrote. */
  async writeDisabled(input: CreateApiKeyInput): Promise<DisabledApiKey> {
    return this.lifecycle.writeDisabled(input);
  }

  async reopenDisabled(
    input: Parameters<ApiKeyLifecycleService["reopenDisabled"]>[0],
  ): Promise<DisabledApiKey> {
    return this.lifecycle.reopenDisabled(input);
  }

  async grantAndActivate(key: DisabledApiKey): Promise<{ token: string; apiKey: ApiKey }> {
    return this.lifecycle.grantAndActivate(key);
  }

  async update(input: UpdateApiKeyInput): Promise<ApiKey> {
    return this.lifecycle.update(input);
  }

  /** Retires a key the platform minted for itself; false for one already gone. */
  async revokeSystemManaged(
    input: Parameters<ApiKeyLifecycleService["revokeSystemManaged"]>[0],
  ): Promise<boolean> {
    return this.lifecycle.revokeSystemManaged(input);
  }

  /** Suspension (ADR-209): the person's keys and their sole-member organizations' keys. */
  async revokeForSuspension(input: RevokeForSuspensionInput): Promise<SuspensionKeysRevoked> {
    return this.lifecycle.revokeForSuspension(input);
  }

  /** The hourly sweep of one reserved name: revokes the elapsed keys and counts them. */
  async revokeExpiredByName(
    input: Parameters<ApiKeyLifecycleService["revokeExpiredByName"]>[0],
  ): Promise<number> {
    return this.lifecycle.revokeExpiredByName(input);
  }

  /** The hourly sweep's last step: releases what recently revoked system keys still hold. */
  async releaseRecentlyRevokedGrants(input: { now: Instant }): Promise<void> {
    await this.revokedGrants.releaseRecent(input);
  }

  /** Suspension (ADR-209): the legacy keys of the person's sole-member organizations' projects. */
  async revokeLegacyProjectKeys(
    input: RevokeLegacyProjectKeysInput,
  ): Promise<SuspensionKeysRevoked> {
    return this.legacySuspension.revokeLegacyProjectKeys(input);
  }

  /** Retires the live keys minted under one key; the docs playground revocation's cascade. */
  async revokeChildren(
    input: Parameters<ApiKeyLifecycleService["revokeChildren"]>[0],
  ): Promise<number> {
    return this.lifecycle.revokeChildren(input);
  }

  async updateAsCaller(input: UpdateApiKeyInput): Promise<ApiKey> {
    try {
      return await this.lifecycle.update(input);
    } catch (error) {
      if (error instanceof ApiKeyNotOwnedError) {
        throw new ApiKeyNotFoundError(input.id, { reasons: [error] });
      }
      throw error;
    }
  }

  async findVerifiedToken(input: { token: string }): Promise<ApiKeyVerification | null> {
    return this.tokens.findVerifiedToken(input);
  }

  async findResolvedToken(input: {
    token: string;
    projectId?: string | null;
  }): Promise<ResolvedApiKeyCredential | null> {
    return this.tokens.findResolvedToken(input);
  }

  async resolveOrganizationToken(input: { token: string }): Promise<OrganizationApiKeyResolution> {
    return this.tokens.resolveOrganizationToken(input);
  }

  async resolveVisibleProjects(input: {
    apiKeyId: string;
    organizationId: string;
  }): Promise<ApiKeyVisibleProjects> {
    return this.visibility.resolveVisibleProjects(input);
  }

  markUsed(input: { id: string }): void {
    this.lastUsed.markUsed(input);
  }

  async list(input: { userId: string; organizationId: string }): Promise<ApiKey[]> {
    return this.catalog.list(input);
  }

  async listAll(input: { organizationId: string }): Promise<ApiKey[]> {
    return this.catalog.listAll(input);
  }

  findKeyFactsForOrganization(input: { organizationId: string }): Promise<ApiKeyFacts[]> {
    return this.catalog.findKeyFactsForOrganization(input);
  }

  async listForCaller(input: ApiKeyCredentialCheck): Promise<ApiKey[]> {
    return this.catalog.listForCaller(input);
  }

  async revoke(input: RevokeApiKeyInput): Promise<ApiKey> {
    return this.lifecycle.revoke(input);
  }

  async rotate(input: RotateApiKeyInput): Promise<{ token: string; apiKey: ApiKey }> {
    return this.rotation.rotate(input);
  }

  async ensureCallerIsOrgMember(input: { userId: string; organizationId: string }): Promise<void> {
    return this.policy.ensureCallerIsOrgMember(input);
  }

  async assertSelectionWithinCeiling(input: {
    userId: string;
    organizationId: string;
    bindings: (ApiKeyScope & { role: "CUSTOM" })[];
    permissions: string[];
  }): Promise<void> {
    return this.policy.assertSelectionWithinCeiling(input);
  }

  async grantablePermissions(
    input: Parameters<ApiKeyGrantPolicyService["grantablePermissions"]>[0],
  ): Promise<string[]> {
    return this.policy.grantablePermissions(input);
  }

  async isOrgAdmin(input: { userId: string; organizationId: string }): Promise<boolean> {
    return this.policy.isOrgAdmin(input);
  }

  async isOrgAdminApiKey(input: { apiKeyId: string; organizationId: string }): Promise<boolean> {
    return this.policy.isOrgAdminApiKey(input);
  }

  async findById(input: { id: string }): Promise<ApiKey | null> {
    return this.catalog.findById(input);
  }

  async getByIdForCaller(input: {
    id: string;
    organizationId: string;
    callerUserId: string | null;
    callerCanReadAnyKey: boolean;
  }): Promise<ApiKeyDetail> {
    return this.catalog.getByIdForCaller(input);
  }

  async findNameByIdInOrg(input: {
    id: string;
    organizationId: string;
  }): Promise<ApiKeyName | null> {
    return this.catalog.findNameByIdInOrg(input);
  }

  async getUserBindings(input: {
    userId: string;
    organizationId: string;
  }): Promise<ApiKeyBinding[]> {
    return this.catalog.getUserBindings(input);
  }

  async getOrgProjects(input: { organizationId: string }): Promise<ApiKeyProject[]> {
    return this.catalog.getOrgProjects(input);
  }

  async getOrgTeams(input: { organizationId: string }): Promise<ApiKeyTeam[]> {
    return this.catalog.getOrgTeams(input);
  }

  async getOrgMembers(input: { organizationId: string }): Promise<ApiKeyUser[]> {
    return this.catalog.getOrgMembers(input);
  }

  async findIngestionKey(input: {
    organizationId: string;
    projectId: string;
    sourceType: string;
  }): Promise<ApiKey | null> {
    return this.catalog.findIngestionKey(input);
  }

  async listIngestionKeysForProject(input: {
    organizationId: string;
    projectId: string;
  }): Promise<ApiKey[]> {
    return this.catalog.listIngestionKeysForProject(input);
  }

  async findByLookupId(input: { lookupId: string }): Promise<ApiKey | null> {
    return this.catalog.findByLookupId(input);
  }

  async findIngestionKeysForUser(input: {
    organizationId: string;
    userId: string;
  }): Promise<ApiKey[]> {
    return this.catalog.findIngestionKeysForUser(input);
  }

  async validateCliSelection(input: {
    userId: string;
    organizationId: string;
    selection: CliKeySelection;
  }): Promise<CliKeySelection> {
    return this.cli.validateCliSelection(input);
  }

  async findDefaultCliSelection(input: {
    userId: string;
    organizationId: string;
  }): Promise<CliKeySelection | null> {
    return this.cli.findDefaultCliSelection(input);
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
    return this.cli.mintCliLoginKey(input);
  }

  async revokeCliLoginKeysForDevice(input: {
    userId: string;
    organizationId: string;
    deviceLabel: string;
    exceptApiKeyId?: string;
    createdBefore?: Instant;
  }): Promise<void> {
    return this.cli.revokeCliLoginKeysForDevice(input);
  }

  async revokeCliSessionKey(input: {
    apiKeyId: string;
    userId: string;
    organizationId: string;
    cause?: CliSessionRevocationCause;
  }): Promise<CliSessionKeyRevocation> {
    return this.cli.revokeCliSessionKey(input);
  }

  async applySessionCeiling(input: {
    organizationId: string;
    maxSessionDurationDays: number;
  }): Promise<number> {
    return this.cli.applySessionCeiling(input);
  }

  async revokeCliLoginKeyForLogout(input: {
    apiKeyId: string;
    userId: string;
    organizationId: string;
  }): Promise<void> {
    return this.cli.revokeCliLoginKeyForLogout(input);
  }

  async extendCliLoginKeyExpiry(input: {
    apiKeyId: string;
    userId: string;
    organizationId: string;
    sessionStartedAtMs: number;
    maxSessionDurationDays: number;
    refreshWindowMs: number;
  }): Promise<void> {
    return this.cli.extendCliLoginKeyExpiry(input);
  }

  async enrichBindingsWithNames(input: {
    bindings: ApiKeyBinding[];
    organizationId?: string;
  }): Promise<ApiKeyBindingNames> {
    return this.enrichment.enrichBindingsWithNames(input);
  }

  async enrichApiKeyList(input: { apiKeys: ApiKey[] }): Promise<ApiKeyListEnrichment> {
    return this.enrichment.enrichApiKeyList(input);
  }
}
