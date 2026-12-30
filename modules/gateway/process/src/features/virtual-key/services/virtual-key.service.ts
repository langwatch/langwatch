/**
 * The virtual-key surface the transports call. Reads answer here; every mutation is delegated to
 * the collaborator that owns its half of the write path, so this stays one place to look up what a
 * caller may ask of a key rather than a second copy of the invariants.
 */

import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { ScopeInput, VirtualKeyWithScopes } from "@langwatch/gateway-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { type Instant, nowInstant } from "@langwatch/time";

import type { GatewayAuditRepository } from "../../../repositories/gateway-audit.repository.ts";
import type { GatewayChangeEventsRepository } from "../../../repositories/gateway-change-event.repository.ts";
import type { GatewayKeyBudgetRepository } from "../../../repositories/gateway-key-budget.repository.ts";
import type { GatewayTransactionRepository } from "../../../repositories/gateway-transaction.repository.ts";
import type {
  GatewayLicensedKey,
  GatewayVirtualKeyOpsRow,
  GatewayVirtualKeyRepository,
} from "../../../repositories/gateway-virtual-key.repository.ts";
import type { GatewayGovernanceSignals } from "../../../services/gateway-governance-events.service.ts";
import type { GatewayScopeResolutionService } from "../../../services/gateway-scope-resolution.service.ts";
import { VirtualKeyBudgetService } from "./virtual-key-budget.service.ts";
import type { GatewayVirtualKeyCrypto } from "./virtual-key-crypto.service.ts";
import { VirtualKeyLangwatchModelsService } from "./virtual-key-langwatch-models.service.ts";
import { VirtualKeyLineageService } from "./virtual-key-lineage.service.ts";
import { VirtualKeyProvisioningService } from "./virtual-key-provisioning.service.ts";
import { VirtualKeyRotationService } from "./virtual-key-rotation.service.ts";
import { VirtualKeyStatusService } from "./virtual-key-status.service.ts";
import {
  VirtualKeyValidationService,
  type CreatedVirtualKey,
  type CreateVirtualKeyInput,
  type RevokeVirtualKeyInput,
  type RotateVirtualKeyInput,
  type UpdateVirtualKeyInput,
} from "./virtual-key-validation.service.ts";

export class VirtualKeyService {
  private readonly repository: GatewayVirtualKeyRepository;
  private readonly crypto: GatewayVirtualKeyCrypto;
  private readonly provisioning: VirtualKeyProvisioningService;
  private readonly rotation: VirtualKeyRotationService;
  private readonly status: VirtualKeyStatusService;
  private readonly langwatchModels: VirtualKeyLangwatchModelsService;
  private readonly validation: VirtualKeyValidationService;

  private constructor({
    repository,
    crypto,
    provisioning,
    rotation,
    status,
    langwatchModels,
    validation,
  }: {
    repository: GatewayVirtualKeyRepository;
    crypto: GatewayVirtualKeyCrypto;
    provisioning: VirtualKeyProvisioningService;
    rotation: VirtualKeyRotationService;
    status: VirtualKeyStatusService;
    langwatchModels: VirtualKeyLangwatchModelsService;
    validation: VirtualKeyValidationService;
  }) {
    this.validation = validation;
    this.langwatchModels = langwatchModels;
    this.repository = repository;
    this.crypto = crypto;
    this.provisioning = provisioning;
    this.rotation = rotation;
    this.status = status;
  }

  static create(input: {
    transactions: GatewayTransactionRepository;
    keyBudgets: GatewayKeyBudgetRepository;
    scopeResolution: GatewayScopeResolutionService;
    projects: ProjectApi;
    repository: GatewayVirtualKeyRepository;
    changeEvents: GatewayChangeEventsRepository;
    auditLog: GatewayAuditRepository;
    crypto: GatewayVirtualKeyCrypto;
    governanceSignals?: GatewayGovernanceSignals;
    /** The standing a create is refused on (ADR-210). */
    standing: Pick<AuthzApi, "getStanding">;
    /** The requesting key a new key's person is read from (ADR-210). */
    apiKeys: Pick<ApiKeyApi, "findById">;
    /** The outbound address policy a credential's endpoint is checked against at write. */
    destinationPolicy?: Readonly<{ blockLocal: boolean; allowedHosts: readonly string[] }>;
  }): VirtualKeyService {
    const validation = VirtualKeyValidationService.create({
      repository: input.repository,
      scopeResolution: input.scopeResolution,
      projects: input.projects,
      ...(input.destinationPolicy ? { destinationPolicy: input.destinationPolicy } : {}),
    });
    const budgets = VirtualKeyBudgetService.create({
      keyBudgets: input.keyBudgets,
      changeEvents: input.changeEvents,
      auditLog: input.auditLog,
    });
    const shared = {
      transactions: input.transactions,
      repository: input.repository,
      changeEvents: input.changeEvents,
      auditLog: input.auditLog,
      validation,
      budgets,
      governanceSignals: input.governanceSignals,
    };

    return new VirtualKeyService({
      validation,
      repository: input.repository,
      crypto: input.crypto,
      provisioning: VirtualKeyProvisioningService.create({
        ...shared,
        crypto: input.crypto,
        lineages: VirtualKeyLineageService.create(input),
      }),
      rotation: VirtualKeyRotationService.create({
        transactions: input.transactions,
        repository: input.repository,
        changeEvents: input.changeEvents,
        auditLog: input.auditLog,
        crypto: input.crypto,
        validation,
        governanceSignals: input.governanceSignals,
      }),
      status: VirtualKeyStatusService.create(shared),
      langwatchModels: VirtualKeyLangwatchModelsService.create({
        transactions: input.transactions,
        repository: input.repository,
        changeEvents: input.changeEvents,
        auditLog: input.auditLog,
        crypto: input.crypto,
      }),
    });
  }

  async getAll(organizationId: string): Promise<VirtualKeyWithScopes[]> {
    return this.repository.findAllInOrganization(organizationId);
  }

  findLiveWithPrincipal(input: {
    organizationId?: string;
    principalUserId?: string;
  }): Promise<VirtualKeyWithScopes[]> {
    return this.repository.findLiveWithPrincipal(input);
  }

  /** One page of the organization's keys, newest first. */
  async getPage(args: {
    organizationId: string;
    limit: number;
    cursor: { createdAt: Instant; id: string } | null;
    externalId?: string;
  }): Promise<VirtualKeyWithScopes[]> {
    return this.repository.findPageInOrganization(args);
  }

  async getAllForScope(scope: ScopeInput): Promise<VirtualKeyWithScopes[]> {
    return this.repository.findAllForScope(scope);
  }

  /**
   * Display names for the keys a page of spend rows names, via
   * `findMetaByIds` (three columns) rather than a raw `findMany`. Fenced by
   * the owning organization so an id list can't leak across tenants.
   */
  async resolveNames(input: {
    organizationId: string;
    virtualKeyIds: readonly string[];
  }): Promise<{ id: string; name: string }[]> {
    const rows = await this.repository.findMetaByIds({
      organizationId: input.organizationId,
      ids: [...input.virtualKeyIds],
    });

    return rows.map((row) => ({ id: row.id, name: row.name }));
  }

  /**
   * Customer-facing single read. A product-managed key reports as absent
   * rather than forbidden — the caller has no legitimate use for one, and a
   * distinct error would confirm the id exists.
   */
  async findById(id: string, organizationId: string): Promise<VirtualKeyWithScopes | null> {
    const vk = await this.repository.findById({ id, organizationId });
    if (!vk || VirtualKeyValidationService.isProductManaged(vk)) {
      return null;
    }

    return vk;
  }

  /** The organization's keys among these ids, product-managed ones too: staff reads only. */
  findByIdsInternal(input: {
    organizationId: string;
    ids: readonly string[];
  }): Promise<VirtualKeyWithScopes[]> {
    return this.repository.findByIdsInOrganization(input);
  }

  /** Every key a project reaches, product-managed ones too, oldest first: staff reads only. */
  findRefsForProjectInternal(input: {
    organizationId: string;
    projectId: string;
  }): Promise<{ id: string; createdAt: Instant }[]> {
    return this.repository.findRefsForProject(input);
  }

  /** The keys among these ids in any organization, no key material: staff reads only. */
  findOpsRowsByIdsInternal(input: { ids: readonly string[] }): Promise<GatewayVirtualKeyOpsRow[]> {
    return this.repository.findOpsRowsByIds(input);
  }

  /** The first `limit` keys that serve at `now`, product-managed ones too: staff reads only. */
  findLiveInOrganizationInternal(input: {
    organizationId: string;
    now: Instant;
    limit: number;
  }): Promise<VirtualKeyWithScopes[]> {
    return this.repository.findLiveInOrganization(input);
  }

  /** Used by the `/resolve-key` hot path — do not expose on public tRPC. */
  async findByHashedSecretInternal(hashedSecret: string): Promise<VirtualKeyWithScopes | null> {
    return this.repository.findByHashedSecret(hashedSecret);
  }

  /** Used by internal Gateway transports after their format check succeeds. */
  async findBySecretInternal(
    secret: string,
  ): Promise<(VirtualKeyWithScopes & { presentedPreviousSecret: boolean }) | null> {
    const hashedSecret = this.crypto.hashSecret(secret);
    const found = await this.findByHashedSecretInternal(hashedSecret);
    return found
      ? { ...found, presentedPreviousSecret: found.hashedSecret !== hashedSecret }
      : null;
  }

  /** The project {@link create} stores for the key's traces, whose guardrails the key runs. */
  resolveNewTraceProject({
    organizationId,
    scopes,
    traceProjectId = null,
  }: Pick<CreateVirtualKeyInput, "organizationId" | "scopes" | "traceProjectId">): Promise<string> {
    return this.validation.resolveStoredTraceDestination({
      organizationId,
      scopes,
      traceProjectId,
    });
  }

  /** The same after {@link update}. */
  resolveNextTraceProject(args: {
    existing: VirtualKeyWithScopes;
    input: UpdateVirtualKeyInput;
  }): Promise<string> {
    return this.validation.nextStoredTraceDestination(args);
  }

  /** Mints a key, its scopes and its optional cap in one transaction. */
  async create(input: CreateVirtualKeyInput): Promise<CreatedVirtualKey> {
    return this.provisioning.create(input);
  }

  /** Applies an edit, with every changed control audited. */
  async update(input: UpdateVirtualKeyInput): Promise<VirtualKeyWithScopes> {
    return this.provisioning.update(input);
  }

  /** Mints a new secret, the previous one honoured through its grace window. */
  async rotate(input: RotateVirtualKeyInput): Promise<CreatedVirtualKey> {
    return this.rotation.rotate(input);
  }

  /** Terminal stop: the key dies and its own caps are archived. */
  async revoke(input: RevokeVirtualKeyInput): Promise<VirtualKeyWithScopes> {
    return this.status.revoke(input);
  }

  /** Suspension (ADR-209): every unrevoked key of the organization, counted. */
  async revokeOrganization(input: {
    organizationId: string;
    actorUserId: string;
  }): Promise<{ revoked: number }> {
    return this.status.revokeOrganization(input);
  }

  /** Suspension (ADR-209): the person's unrevoked keys in these organizations, counted. */
  async revokeOfUser(input: {
    organizationIds: readonly string[];
    userId: string;
    actorUserId: string;
  }): Promise<{ revoked: number }> {
    return this.status.revokeOfUser(input);
  }

  /** The project's managed model key a LangWatch API key resolves to, made once (ruling 8). */
  async ensureLangwatchModelsKeyInternal(input: {
    id: string;
    organizationId: string;
    projectId: string;
  }): Promise<VirtualKeyWithScopes> {
    return this.langwatchModels.ensure(input);
  }

  /** Ends a product-managed key for the feature that owns it. Safe to repeat. */
  async revokeManagedInternal(input: RevokeVirtualKeyInput): Promise<void> {
    await this.status.revokeManagedInternal(input);
  }

  /** Makes every gateway resolve a product-managed key again, unchanged. */
  async invalidateManagedInternal(input: { id: string; organizationId: string }): Promise<void> {
    await this.status.invalidateManagedInternal(input);
  }

  /** Replaces the platform services a CONNECT key may serve. Safe to repeat. */
  async setConnectServicesInternal(input: {
    id: string;
    organizationId: string;
    services: readonly string[];
  }): Promise<void> {
    await this.status.setConnectServicesInternal(input);
  }

  /** Records the license a CONNECT key serves. Safe to repeat. */
  async setLicenseFactsInternal(input: {
    id: string;
    organizationId: string;
    licenseId?: string;
    tokenHash: string;
    instanceId: string | null;
    expiresAt: Instant | null;
  }): Promise<void> {
    await this.status.setLicenseFactsInternal(input);
  }

  /** Used by the `/resolve-key` license-token path — do not expose on public tRPC. */
  async findByLicenseTokenHashInternal(tokenHash: string): Promise<GatewayLicensedKey | null> {
    return this.repository.findByLicenseTokenHash(tokenHash);
  }

  /** The managed-key path's idempotency read; do not expose on public tRPC. */
  async findConnectKeyIdsForLicenseInternal(input: {
    organizationId: string;
    licenseId: string;
  }): Promise<string[]> {
    return this.repository.findConnectKeyIdsForLicense(input);
  }

  /** Reversible stop, leaving budgets and key material untouched. */
  async disable(input: {
    id: string;
    organizationId: string;
    actorUserId: string;
    reason?: string | null;
  }): Promise<VirtualKeyWithScopes> {
    return this.status.disable(input);
  }

  /** Reverse of disable: restores ACTIVE without touching anything else. */
  async enable(input: {
    id: string;
    organizationId: string;
    actorUserId: string;
  }): Promise<VirtualKeyWithScopes> {
    return this.status.enable(input);
  }

  async touchUsage(id: string): Promise<void> {
    await this.repository.recordUsage(id, nowInstant());
  }
}
