import type { Instant } from "@langwatch/time";

/** Shared projection required whenever a virtual key materialises routing policy. */
export const gatewayRoutingPolicySelect = {
  id: true,
  name: true,
  modelAliases: true,
  defaultModel: true,
  policyRules: true,
} as const;

import type {
  GatewayVirtualKeyRecord,
  GatewayVirtualKeyScope,
  ResourceMetadata,
  VirtualKeyProviderCredentialKeys,
  VirtualKeyPurpose,
} from "@langwatch/gateway-contract";

import type { GatewayPersistenceTransaction } from "./gateway-transaction.repository.ts";

/** A live key a fleet sweep listed: who it is for and where its traces land, nothing secret. */
export type GatewayRecentlyUsedKey = Readonly<{
  id: string;
  organizationId: string;
  name: string;
  principalUserId: string | null;
  traceProjectId: string | null;
}>;

/** A key's owner, lifecycle and scopes for a staff read: no secret, hash, prefix or config. */
export type GatewayVirtualKeyOpsRow = Readonly<{
  id: string;
  organizationId: string;
  name: string;
  status: GatewayVirtualKeyRecord["status"];
  purpose: VirtualKeyPurpose;
  createdAt: Instant;
  revokedAt: Instant | null;
  disabledAt: Instant | null;
  principalUserId: string | null;
  traceProjectId: string | null;
  scopes: GatewayVirtualKeyScope[];
}>;

/** A CONNECT key with the license facts licensing wrote onto it. */
export type GatewayLicensedKey = Readonly<{
  key: GatewayVirtualKeyRecord;
  instanceId: string | null;
  expiresAt: Instant | null;
  services: string[];
}>;

export type CreateGatewayVirtualKeyInput = {
  id: string;
  organizationId: string;
  name: string;
  description?: string | null;
  hashedSecret: string;
  displayPrefix: string;
  principalUserId?: string | null;
  /** Written once, at creation (ADR-210). */
  lineageUserId?: string | null;
  lineageApiKeyId?: string | null;
  config: unknown;
  externalId?: string | null;
  metadata?: unknown;
  createdById: string;
  scopes: GatewayVirtualKeyScope[];
  traceProjectId?: string | null;
  expiresAt?: Instant | null;
  routingPolicyId?: string | null;
  routingMode?: "FALLBACK_ALL" | "NONE" | "POLICY";
  purpose?: "LANGY" | "USER" | "CONNECT" | "LANGWATCH_MODELS";
  /** The key's own provider credential in clear; the repository seals it at rest. */
  providerCredential?: VirtualKeyProviderCredentialKeys | null;
};

/**
 * The columns an edit writes. `externalId` and `metadata` fold absent and
 * null apart: an absent key leaves the stored value alone, an explicit null
 * clears it, so the two cannot be collapsed into one optional.
 */
export type UpdateGatewayVirtualKeyInput = {
  id: string;
  organizationId: string;
  /** Undefined writes over whatever the row holds; a revision writes only over that one. */
  seenRevision?: string | undefined;
  name: string;
  description: string | null;
  config: unknown;
  externalId?: string | null;
  metadata?: ResourceMetadata;
  routingPolicyId?: string | null;
  expiresAt?: Instant | null;
  traceProjectId: string;
  routingMode: "FALLBACK_ALL" | "NONE" | "POLICY";
  /** Undefined leaves the stored credential alone; a value replaces it; null clears it. */
  providerCredential?: VirtualKeyProviderCredentialKeys | null;
};

export type SetGatewayVirtualKeyDisabledInput = {
  id: string;
  organizationId: string;
  disabled: boolean;
  reason: string | null;
};

export abstract class GatewayVirtualKeyRepository {
  abstract findById(
    input: { id: string; organizationId: string },
    transaction?: GatewayPersistenceTransaction,
  ): Promise<GatewayVirtualKeyRecord | null>;
  abstract findByIdGlobal(
    id: string,
    transaction?: GatewayPersistenceTransaction,
  ): Promise<GatewayVirtualKeyRecord | null>;
  abstract findByHashedSecret(
    hashedSecret: string,
    transaction?: GatewayPersistenceTransaction,
  ): Promise<GatewayVirtualKeyRecord | null>;
  /**
   * Just name and prefix, for keys the caller already has ids for (usage
   * labels ledger rows). Scoped to the organization even though ids alone
   * would find the rows, so a stray id list can't leak across tenants.
   */
  abstract findMetaByIds(input: {
    organizationId: string;
    ids: string[];
  }): Promise<{ id: string; name: string; displayPrefix: string }[]>;
  abstract findPageInOrganization(input: {
    organizationId: string;
    limit: number;
    cursor: { createdAt: Instant; id: string } | null;
    externalId?: string;
  }): Promise<GatewayVirtualKeyRecord[]>;
  /** The organization's keys among these ids, product-managed ones included, oldest first. */
  abstract findByIdsInOrganization(input: {
    organizationId: string;
    ids: readonly string[];
  }): Promise<GatewayVirtualKeyRecord[]>;
  /** Every key of the organization scoped to, or tracing into, the project, oldest first. */
  abstract findRefsForProject(input: {
    organizationId: string;
    projectId: string;
  }): Promise<{ id: string; createdAt: Instant }[]>;
  /** The keys among these ids in any organization, product-managed ones included, oldest first. */
  abstract findOpsRowsByIds(input: { ids: readonly string[] }): Promise<GatewayVirtualKeyOpsRow[]>;
  /** The first `limit` keys that serve at `now`, product-managed ones included, oldest first. */
  abstract findLiveInOrganization(input: {
    organizationId: string;
    now: Instant;
    limit: number;
  }): Promise<GatewayVirtualKeyRecord[]>;
  abstract findAllInOrganization(
    organizationId: string,
    transaction?: GatewayPersistenceTransaction,
  ): Promise<GatewayVirtualKeyRecord[]>;
  /** Every unrevoked key of the organization, product-managed ones too: a suspension's read. */
  abstract findUnrevokedInOrganization(
    organizationId: string,
    transaction?: GatewayPersistenceTransaction,
  ): Promise<GatewayVirtualKeyRecord[]>;
  /**
   * Unrevoked keys in these organizations the person created or holds: a suspension's read. A
   * product-managed key answers to no person (ADR-210), so it is never one of them.
   */
  abstract findUnrevokedOfUser(input: {
    organizationIds: readonly string[];
    userId: string;
  }): Promise<GatewayVirtualKeyRecord[]>;
  /**
   * Live keys held by a person (any person when unnamed), newest first: main's
   * personal-key reads.
   */
  abstract findLiveWithPrincipal(input: {
    organizationId?: string;
    principalUserId?: string;
  }): Promise<GatewayVirtualKeyRecord[]>;
  /**
   * Every organization's active, unrevoked keys of one purpose whose `lastUsedAt` is at or after
   * `since`, oldest id first: the fleet sweeps' only cross-organization read of the key table.
   */
  abstract findLiveUsedSince(input: {
    purpose: VirtualKeyPurpose;
    since: Instant;
  }): Promise<GatewayRecentlyUsedKey[]>;
  abstract findAllForScope(
    scope: GatewayVirtualKeyScope,
    transaction?: GatewayPersistenceTransaction,
  ): Promise<GatewayVirtualKeyRecord[]>;
  abstract create(
    input: CreateGatewayVirtualKeyInput,
    transaction?: GatewayPersistenceTransaction,
  ): Promise<GatewayVirtualKeyRecord>;
  /**
   * The key's own provider credential opened for the gateway bundle, or null when it has none or
   * the seal will not open. The only read that returns the secret fields.
   */
  abstract findProviderCredentialKeys(input: {
    id: string;
    organizationId: string;
  }): Promise<VirtualKeyProviderCredentialKeys | null>;
  /**
   * Applies an edit and bumps the revision the gateway long-polls on.
   * @throws VirtualKeyChangedError when the row is no longer at `seenRevision`.
   */
  abstract update(
    input: UpdateGatewayVirtualKeyInput,
    transaction?: GatewayPersistenceTransaction,
  ): Promise<GatewayVirtualKeyRecord>;
  /**
   * The organization a routing policy belongs to, for the check that a key
   * may only name one of its own. Null when no such policy exists.
   */
  abstract findRoutingPolicyOwner(input: {
    routingPolicyId: string;
  }): Promise<{ organizationId: string } | null>;
  abstract replaceScopes(
    id: string,
    scopes: GatewayVirtualKeyScope[],
    transaction?: GatewayPersistenceTransaction,
  ): Promise<void>;
  /**
   * Named rather than positional on purpose: `newHashedSecret` and
   * `previousHashedSecret` are both strings, and transposing them at a call
   * site compiles — leaving the retired secret as the live one.
   */
  abstract rotateSecret(
    input: {
      id: string;
      organizationId: string;
      newHashedSecret: string;
      newDisplayPrefix: string;
      previousHashedSecret: string;
      previousSecretValidUntil: Instant;
    },
    transaction?: GatewayPersistenceTransaction,
  ): Promise<GatewayVirtualKeyRecord>;
  abstract revoke(
    input: { id: string; organizationId: string; revokedById: string },
    transaction?: GatewayPersistenceTransaction,
  ): Promise<GatewayVirtualKeyRecord>;
  /** Deletes the key's own provider credential and leaves every other column as it is. */
  abstract clearProviderCredential(
    input: { id: string; organizationId: string },
    transaction?: GatewayPersistenceTransaction,
  ): Promise<GatewayVirtualKeyRecord>;
  abstract setDisabled(
    input: SetGatewayVirtualKeyDisabledInput,
    transaction?: GatewayPersistenceTransaction,
  ): Promise<GatewayVirtualKeyRecord>;
  /** A LANGWATCH_MODELS key made ACTIVE again, revocation and disablement cleared; no other. */
  abstract reactivateManaged(
    input: { id: string; organizationId: string },
    transaction?: GatewayPersistenceTransaction,
  ): Promise<GatewayVirtualKeyRecord>;
  /**
   * Replaces the platform services a CONNECT key may serve and bumps its
   * revision. False when no such CONNECT key exists in the organization.
   */
  abstract setConnectServices(
    input: { id: string; organizationId: string; services: readonly string[] },
    transaction?: GatewayPersistenceTransaction,
  ): Promise<boolean>;
  /**
   * Records the license a CONNECT key serves and bumps its revision. False when
   * no such CONNECT key exists in the organization.
   */
  abstract setLicenseFacts(
    input: {
      id: string;
      organizationId: string;
      licenseId?: string;
      tokenHash: string;
      instanceId: string | null;
      expiresAt: Instant | null;
    },
    transaction?: GatewayPersistenceTransaction,
  ): Promise<boolean>;
  /** The CONNECT key a license token resolves to, by the token's registry hash. */
  abstract findByLicenseTokenHash(tokenHash: string): Promise<GatewayLicensedKey | null>;
  /** Unrevoked CONNECT keys of one licence in one organization, oldest first. */
  abstract findConnectKeyIdsForLicense(input: {
    organizationId: string;
    licenseId: string;
  }): Promise<string[]>;
  abstract recordUsage(
    id: string,
    at: Instant,
    transaction?: GatewayPersistenceTransaction,
  ): Promise<void>;
}
