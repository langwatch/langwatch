import {
  identityPatchData,
  type GatewayVirtualKeyRecord,
  type GatewayVirtualKeyScope,
  type VirtualKeyProviderCredentialKeys,
  type VirtualKeyProviderCredentialSummary,
  type VirtualKeyPurpose,
} from "@langwatch/gateway-contract";
import { nowInstant, Temporal, type Instant } from "@langwatch/time";

import {
  GatewayVirtualKeyRepository,
  type CreateGatewayVirtualKeyInput,
  type GatewayLicensedKey,
  type GatewayRecentlyUsedKey,
  type GatewayVirtualKeyOpsRow,
  type SetGatewayVirtualKeyDisabledInput,
  type UpdateGatewayVirtualKeyInput,
} from "../gateway-virtual-key.repository.ts";
import {
  memoryKeysetAfter,
  memoryKeysetCompare,
  MemoryGatewayRowNotFoundError,
  MemoryGatewayUniqueConflictError,
  type MemoryGatewayStore,
} from "./memory.gateway.store.ts";

/** Virtual keys over the shared key rows, joined to the seeded principals and routing policies. */
export class MemoryGatewayVirtualKeyRepository extends GatewayVirtualKeyRepository {
  static create(store: MemoryGatewayStore): MemoryGatewayVirtualKeyRepository {
    return new MemoryGatewayVirtualKeyRepository(store);
  }

  private constructor(private readonly store: MemoryGatewayStore) {
    super();
  }

  async findById(input: {
    id: string;
    organizationId: string;
  }): Promise<GatewayVirtualKeyRecord | null> {
    const key = this.store.virtualKeys.get(input.id);
    return key?.organizationId === input.organizationId ? this.#joined(key) : null;
  }

  async findByIdGlobal(id: string): Promise<GatewayVirtualKeyRecord | null> {
    const key = this.store.virtualKeys.get(id);
    return key ? this.#joined(key) : null;
  }

  async findByHashedSecret(hashedSecret: string): Promise<GatewayVirtualKeyRecord | null> {
    const now = nowInstant();
    const key = this.#keys().find(
      (row) =>
        row.hashedSecret === hashedSecret ||
        (row.previousHashedSecret === hashedSecret &&
          row.previousSecretValidUntil !== null &&
          Temporal.Instant.compare(row.previousSecretValidUntil, now) > 0),
    );
    return key ? this.#joined(key) : null;
  }

  async findMetaByIds(input: {
    organizationId: string;
    ids: string[];
  }): Promise<{ id: string; name: string; displayPrefix: string }[]> {
    const ids = new Set(input.ids);
    return this.#keys()
      .filter((key) => key.organizationId === input.organizationId && ids.has(key.id))
      .map(({ id, name, displayPrefix }) => ({ id, name, displayPrefix }));
  }

  async findPageInOrganization(input: {
    organizationId: string;
    limit: number;
    cursor: { createdAt: Instant; id: string } | null;
    externalId?: string;
  }): Promise<GatewayVirtualKeyRecord[]> {
    const { cursor } = input;
    return this.#keys()
      .filter(
        (key) =>
          key.organizationId === input.organizationId &&
          key.purpose === "USER" &&
          (input.externalId === undefined || key.externalId === input.externalId) &&
          (cursor === null || memoryKeysetAfter(newestFirst(key), [cursor.createdAt, cursor.id])),
      )
      .toSorted((left, right) => memoryKeysetCompare(newestFirst(left), newestFirst(right)))
      .slice(0, input.limit)
      .map((key) => this.#joined(key));
  }

  async findByIdsInOrganization(input: {
    organizationId: string;
    ids: readonly string[];
  }): Promise<GatewayVirtualKeyRecord[]> {
    return this.#oldestFirst(
      (key) => key.organizationId === input.organizationId && input.ids.includes(key.id),
    );
  }

  async findRefsForProject(input: {
    organizationId: string;
    projectId: string;
  }): Promise<{ id: string; createdAt: Instant }[]> {
    return this.#oldestFirst(
      (key) =>
        key.organizationId === input.organizationId &&
        (key.traceProjectId === input.projectId ||
          key.scopes.some(
            (scope) => scope.scopeType === "PROJECT" && scope.scopeId === input.projectId,
          )),
    ).map((key) => ({ id: key.id, createdAt: key.createdAt }));
  }

  async findOpsRowsByIds(input: { ids: readonly string[] }): Promise<GatewayVirtualKeyOpsRow[]> {
    return this.#oldestFirst((key) => input.ids.includes(key.id)).map((key) => ({
      id: key.id,
      organizationId: key.organizationId,
      name: key.name,
      status: key.status,
      purpose: key.purpose,
      createdAt: key.createdAt,
      revokedAt: key.revokedAt,
      disabledAt: key.disabledAt,
      principalUserId: key.principalUserId,
      traceProjectId: key.traceProjectId,
      scopes: key.scopes
        .map(({ scopeType, scopeId }) => ({ scopeType, scopeId }))
        .toSorted(
          (a, b) => a.scopeType.localeCompare(b.scopeType) || a.scopeId.localeCompare(b.scopeId),
        ),
    }));
  }

  async findAllInOrganization(organizationId: string): Promise<GatewayVirtualKeyRecord[]> {
    return this.#newestFirst(
      (key) => key.organizationId === organizationId && key.purpose === "USER",
    );
  }

  async findUnrevokedInOrganization(organizationId: string): Promise<GatewayVirtualKeyRecord[]> {
    return this.#newestFirst(
      (key) => key.organizationId === organizationId && key.revokedAt === null,
    );
  }

  async findUnrevokedOfUser(input: {
    organizationIds: readonly string[];
    userId: string;
  }): Promise<GatewayVirtualKeyRecord[]> {
    return this.#newestFirst(
      (key) =>
        input.organizationIds.includes(key.organizationId) &&
        key.revokedAt === null &&
        key.purpose === "USER" &&
        (key.createdById === input.userId ||
          key.principalUserId === input.userId ||
          key.lineageUserId === input.userId),
    );
  }

  async findLiveWithPrincipal(input: {
    organizationId?: string;
    principalUserId?: string;
  }): Promise<GatewayVirtualKeyRecord[]> {
    return this.#newestFirst(
      (key) =>
        (input.organizationId === undefined || key.organizationId === input.organizationId) &&
        (input.principalUserId === undefined
          ? key.principalUserId !== null
          : key.principalUserId === input.principalUserId) &&
        key.revokedAt === null,
    );
  }

  async findLiveUsedSince(input: {
    purpose: VirtualKeyPurpose;
    since: Instant;
  }): Promise<GatewayRecentlyUsedKey[]> {
    return this.#keys()
      .filter(
        (key) =>
          key.purpose === input.purpose &&
          key.status === "ACTIVE" &&
          key.revokedAt === null &&
          key.lastUsedAt !== null &&
          Temporal.Instant.compare(key.lastUsedAt, input.since) >= 0,
      )
      .toSorted((left, right) => (left.id < right.id ? -1 : 1))
      .map(({ id, organizationId, name, principalUserId, traceProjectId }) => ({
        id,
        organizationId,
        name,
        principalUserId,
        traceProjectId,
      }));
  }

  async findAllForScope(scope: GatewayVirtualKeyScope): Promise<GatewayVirtualKeyRecord[]> {
    return this.#newestFirst(
      (key) =>
        key.purpose === "USER" &&
        key.scopes.some(
          (entry) => entry.scopeType === scope.scopeType && entry.scopeId === scope.scopeId,
        ),
    );
  }

  async create(input: CreateGatewayVirtualKeyInput): Promise<GatewayVirtualKeyRecord> {
    if (this.store.virtualKeys.has(input.id)) throw new MemoryGatewayUniqueConflictError(["id"]);
    this.#assertUnique({
      id: input.id,
      organizationId: input.organizationId,
      externalId: input.externalId ?? null,
      hashedSecret: input.hashedSecret,
    });
    const now = nowInstant();
    const key: GatewayVirtualKeyRecord = {
      id: input.id,
      organizationId: input.organizationId,
      name: input.name,
      description: input.description ?? null,
      status: "ACTIVE",
      purpose: input.purpose ?? "USER",
      externalId: input.externalId ?? null,
      metadata: input.metadata === undefined ? {} : structuredClone(input.metadata),
      disabledAt: null,
      disabledReason: null,
      expiresAt: input.expiresAt ?? null,
      hashedSecret: input.hashedSecret,
      displayPrefix: input.displayPrefix,
      principalUserId: input.principalUserId ?? null,
      lineageUserId: input.lineageUserId ?? null,
      lineageApiKeyId: input.lineageApiKeyId ?? null,
      traceProjectId: input.traceProjectId ?? null,
      config: structuredClone(input.config),
      revision: 1n,
      previousHashedSecret: null,
      previousSecretValidUntil: null,
      revokedAt: null,
      revokedById: null,
      createdAt: now,
      updatedAt: now,
      createdById: input.createdById,
      lastUsedAt: null,
      routingPolicyId: input.routingPolicyId ?? null,
      routingMode: input.routingMode ?? "NONE",
      providerCredential: input.providerCredential
        ? this.#storeCredential(input.id, input.providerCredential)
        : null,
      hasProviderCredential: Boolean(input.providerCredential),
      scopes: input.scopes.map(({ scopeType, scopeId }) => ({ scopeType, scopeId })),
      principalUser: null,
      routingPolicy: null,
    };
    this.store.virtualKeys.set(key.id, key);
    if (key.principalUserId !== null) this.store.mintedAsPersonal.add(key.id);
    this.store.connectColumns.set(key.id, {
      connectServices: [],
      licenseTokenHash: null,
      licenseInstanceId: null,
      licenseExpiresAt: null,
      licenseId: null,
    });

    return this.#joined(key);
  }

  async findUnmarkedPersonalIds(input: {
    afterId: string | null;
    limit: number;
  }): Promise<string[]> {
    return this.#keys()
      .filter((key) => this.#unmarkedPersonal(key) && (input.afterId ?? "") < key.id)
      .map((key) => key.id)
      .toSorted((left, right) => (left < right ? -1 : 1))
      .slice(0, input.limit);
  }

  async markMintedAsPersonal(input: { ids: readonly string[] }): Promise<number> {
    const marked = input.ids.filter((id) => {
      const key = this.store.virtualKeys.get(id);
      return key !== undefined && this.#unmarkedPersonal(key);
    });
    for (const id of marked) this.store.mintedAsPersonal.add(id);
    return marked.length;
  }

  async update(input: UpdateGatewayVirtualKeyInput): Promise<GatewayVirtualKeyRecord> {
    const patch = identityPatchData(input);
    if (patch.externalId !== undefined) {
      this.#assertUnique({
        id: input.id,
        organizationId: input.organizationId,
        externalId: patch.externalId,
        hashedSecret: null,
      });
    }

    return this.#replace(input, (key) => ({
      name: input.name,
      description: input.description,
      config: structuredClone(input.config),
      ...patch,
      ...(input.routingPolicyId === undefined ? {} : { routingPolicyId: input.routingPolicyId }),
      ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
      traceProjectId: input.traceProjectId,
      routingMode: input.routingMode,
      ...(input.providerCredential === undefined
        ? {}
        : {
            providerCredential: this.#writeCredential(input.id, input.providerCredential),
            hasProviderCredential: input.providerCredential !== null,
          }),
      revision: key.revision + 1n,
    }));
  }

  async findProviderCredentialKeys(input: {
    id: string;
    organizationId: string;
  }): Promise<VirtualKeyProviderCredentialKeys | null> {
    const key = this.store.virtualKeys.get(input.id);
    if (key?.organizationId !== input.organizationId) return null;
    const keys = this.store.providerCredentials.get(input.id);
    return keys ? structuredClone(keys) : null;
  }

  #writeCredential(
    id: string,
    keys: VirtualKeyProviderCredentialKeys | null,
  ): VirtualKeyProviderCredentialSummary | null {
    if (keys) return this.#storeCredential(id, keys);
    this.store.providerCredentials.delete(id);
    return null;
  }

  #storeCredential(
    id: string,
    keys: VirtualKeyProviderCredentialKeys,
  ): VirtualKeyProviderCredentialSummary {
    this.store.providerCredentials.set(id, structuredClone(keys));
    return {
      kind: keys.kind,
      baseUrl: keys.baseUrl,
      models: keys.models ? [...keys.models] : null,
      updatedAt: nowInstant().toString(),
    };
  }

  async findRoutingPolicyOwner(input: {
    routingPolicyId: string;
  }): Promise<{ organizationId: string } | null> {
    const policy = this.store.routingPolicies.find((row) => row.id === input.routingPolicyId);
    return policy ? { organizationId: policy.organizationId } : null;
  }

  async replaceScopes(id: string, scopes: GatewayVirtualKeyScope[]): Promise<void> {
    const key = this.store.virtualKeys.get(id);
    if (!key) return;
    this.store.virtualKeys.set(id, {
      ...key,
      scopes: scopes.map(({ scopeType, scopeId }) => ({ scopeType, scopeId })),
    });
  }

  async rotateSecret(input: {
    id: string;
    organizationId: string;
    newHashedSecret: string;
    newDisplayPrefix: string;
    previousHashedSecret: string;
    previousSecretValidUntil: Instant;
  }): Promise<GatewayVirtualKeyRecord> {
    this.#assertUnique({
      id: input.id,
      organizationId: input.organizationId,
      externalId: null,
      hashedSecret: input.newHashedSecret,
    });

    return this.#replace(input, (key) => ({
      hashedSecret: input.newHashedSecret,
      displayPrefix: input.newDisplayPrefix,
      previousHashedSecret: input.previousHashedSecret,
      previousSecretValidUntil: input.previousSecretValidUntil,
      revision: key.revision + 1n,
    }));
  }

  async revoke(input: {
    id: string;
    organizationId: string;
    revokedById: string;
  }): Promise<GatewayVirtualKeyRecord> {
    return this.#replace(input, (key) => ({
      status: "REVOKED",
      revokedAt: nowInstant(),
      revokedById: input.revokedById,
      previousHashedSecret: null,
      previousSecretValidUntil: null,
      providerCredential: this.#writeCredential(input.id, null),
      hasProviderCredential: false,
      revision: key.revision + 1n,
    }));
  }

  async clearProviderCredential(input: {
    id: string;
    organizationId: string;
  }): Promise<GatewayVirtualKeyRecord> {
    return this.#replace(input, () => ({
      providerCredential: this.#writeCredential(input.id, null),
      hasProviderCredential: false,
    }));
  }

  async reactivateManaged(input: {
    id: string;
    organizationId: string;
  }): Promise<GatewayVirtualKeyRecord> {
    const purpose = this.store.virtualKeys.get(input.id)?.purpose;
    if (purpose !== "LANGWATCH_MODELS") {
      throw new MemoryGatewayRowNotFoundError("virtual key", input.id);
    }
    return this.#replace(input, (key) => ({
      status: "ACTIVE",
      revokedAt: null,
      revokedById: null,
      disabledAt: null,
      disabledReason: null,
      revision: key.revision + 1n,
    }));
  }

  async setDisabled(input: SetGatewayVirtualKeyDisabledInput): Promise<GatewayVirtualKeyRecord> {
    // Rotation grace is left alone both ways: a key re-enabled mid-grace keeps its old secret.
    return this.#replace(input, (key) =>
      input.disabled
        ? {
            status: "DISABLED",
            disabledAt: nowInstant(),
            disabledReason: input.reason,
            revision: key.revision + 1n,
          }
        : { status: "ACTIVE", disabledAt: null, disabledReason: null, revision: key.revision + 1n },
    );
  }

  async setConnectServices(input: {
    id: string;
    organizationId: string;
    services: readonly string[];
  }): Promise<boolean> {
    return this.#updateConnect(input, { connectServices: [...input.services] });
  }

  async setLicenseFacts(input: {
    id: string;
    organizationId: string;
    licenseId?: string;
    tokenHash: string;
    instanceId: string | null;
    expiresAt: Instant | null;
  }): Promise<boolean> {
    const holder = [...this.store.connectColumns].find(
      ([id, columns]) => id !== input.id && columns.licenseTokenHash === input.tokenHash,
    );
    if (holder) throw new MemoryGatewayUniqueConflictError(["licenseTokenHash"]);

    return this.#updateConnect(input, {
      licenseTokenHash: input.tokenHash,
      licenseInstanceId: input.instanceId,
      licenseExpiresAt: input.expiresAt,
      ...(input.licenseId ? { licenseId: input.licenseId } : {}),
    });
  }

  async findConnectKeyIdsForLicense(input: {
    organizationId: string;
    licenseId: string;
  }): Promise<string[]> {
    // Map order is insertion order, so the oldest key comes first.
    return [...this.store.virtualKeys.values()]
      .filter((key) => {
        const licenseId = this.store.connectColumns.get(key.id)?.licenseId;
        const named = licenseId === null && key.name === `Connect ${input.licenseId}`;
        return (
          key.organizationId === input.organizationId &&
          key.purpose === "CONNECT" &&
          key.status !== "REVOKED" &&
          (licenseId === input.licenseId || named)
        );
      })
      .map((key) => key.id);
  }

  async findByLicenseTokenHash(tokenHash: string): Promise<GatewayLicensedKey | null> {
    const match = [...this.store.connectColumns].find(
      ([, columns]) => columns.licenseTokenHash === tokenHash,
    );
    const key = match ? this.store.virtualKeys.get(match[0]) : undefined;
    if (!match || key?.purpose !== "CONNECT") return null;

    return {
      key: this.#joined(key),
      instanceId: match[1].licenseInstanceId,
      expiresAt: match[1].licenseExpiresAt,
      services: [...match[1].connectServices],
    };
  }

  async recordUsage(id: string, at: Instant): Promise<void> {
    const key = this.store.virtualKeys.get(id);
    if (!key) throw new MemoryGatewayRowNotFoundError("virtual key", id);
    this.store.virtualKeys.set(id, { ...key, lastUsedAt: at, updatedAt: nowInstant() });
  }

  #unmarkedPersonal(key: GatewayVirtualKeyRecord): boolean {
    return key.principalUserId !== null && !this.store.mintedAsPersonal.has(key.id);
  }

  #oldestFirst(keep: (key: GatewayVirtualKeyRecord) => boolean): GatewayVirtualKeyRecord[] {
    return this.#keys()
      .filter(keep)
      .toSorted(
        (left, right) =>
          Temporal.Instant.compare(left.createdAt, right.createdAt) ||
          left.id.localeCompare(right.id),
      )
      .map((key) => this.#joined(key));
  }

  #keys(): GatewayVirtualKeyRecord[] {
    return [...this.store.virtualKeys.values()];
  }

  #newestFirst(keep: (key: GatewayVirtualKeyRecord) => boolean): GatewayVirtualKeyRecord[] {
    return this.#keys()
      .filter(keep)
      .toSorted((left, right) => Temporal.Instant.compare(right.createdAt, left.createdAt))
      .map((key) => this.#joined(key));
  }

  /** The two joins every live read includes, answered from the seeded rows. */
  #joined(key: GatewayVirtualKeyRecord): GatewayVirtualKeyRecord {
    const user = this.store.users.find((row) => row.id === key.principalUserId);
    const policy = this.store.routingPolicies.find((row) => row.id === key.routingPolicyId);
    return {
      ...key,
      scopes: key.scopes.map((scope) => ({ ...scope })),
      ...(key.providerCredential
        ? { providerCredential: structuredClone(key.providerCredential) }
        : {}),
      principalUser: user ? { id: user.id, name: user.name, email: user.email } : null,
      routingPolicy: policy
        ? {
            id: policy.id,
            name: policy.name,
            modelAliases: policy.modelAliases,
            defaultModel: policy.defaultModel,
            policyRules: policy.policyRules,
          }
        : null,
    };
  }

  #replace(
    target: { id: string; organizationId: string },
    changes: (key: GatewayVirtualKeyRecord) => Partial<GatewayVirtualKeyRecord>,
  ): GatewayVirtualKeyRecord {
    const key = this.store.virtualKeys.get(target.id);
    if (key?.organizationId !== target.organizationId) {
      throw new MemoryGatewayRowNotFoundError("virtual key", target.id);
    }
    const next = { ...key, ...changes(key), updatedAt: nowInstant() };
    this.store.virtualKeys.set(key.id, next);

    return this.#joined(next);
  }

  #updateConnect(
    target: { id: string; organizationId: string },
    changes: Partial<{
      connectServices: string[];
      licenseTokenHash: string | null;
      licenseInstanceId: string | null;
      licenseExpiresAt: Instant | null;
      licenseId: string | null;
    }>,
  ): boolean {
    const key = this.store.virtualKeys.get(target.id);
    const columns = this.store.connectColumns.get(target.id);
    if (key?.organizationId !== target.organizationId || key.purpose !== "CONNECT" || !columns) {
      return false;
    }
    this.store.connectColumns.set(key.id, { ...columns, ...changes });
    this.store.virtualKeys.set(key.id, {
      ...key,
      revision: key.revision + 1n,
      updatedAt: nowInstant(),
    });

    return true;
  }

  /** The table's unique indexes: the id, the secret, and the external id within an organization. */
  #assertUnique(row: {
    id: string;
    organizationId: string;
    externalId: string | null;
    hashedSecret: string | null;
  }): void {
    for (const key of this.#keys()) {
      if (key.id === row.id) continue;
      if (row.hashedSecret !== null && key.hashedSecret === row.hashedSecret) {
        throw new MemoryGatewayUniqueConflictError(["hashedSecret"]);
      }
      if (
        row.externalId !== null &&
        key.organizationId === row.organizationId &&
        key.externalId === row.externalId
      ) {
        throw new MemoryGatewayUniqueConflictError(["organizationId", "externalId"]);
      }
    }
  }
}

function newestFirst(key: GatewayVirtualKeyRecord) {
  return [
    { value: key.createdAt, direction: "desc" },
    { value: key.id, direction: "desc" },
  ] as const;
}
