import type { ApiKey, ApiKeyRevocationCause, ApiKeyScope } from "@langwatch/api-key-contract";
import type { Instant } from "@langwatch/time";

export type StoredApiKey = ApiKey & { hashedSecret: string };
/** A key as its own row holds it: its grants are authz's, joined by the service. */
export type ApiKeyRow = Omit<StoredApiKey, "grants">;
export type ApiKeyCreateRecord = {
  name: string;
  description: string | null;
  lookupId: string;
  hashedSecret: string;
  permissionMode: string;
  userId: string | null;
  createdByUserId: string | null;
  createdByDeviceLabel?: string | null;
  /**
   * The CLI login key of the device session minting this key, so revoking
   * that session revokes this key with it. Undefined/null for every key
   * minted outside a CLI session.
   */
  parentApiKeyId?: string | null;
  organizationId: string;
  expiresAt: Instant | null;
  ingestSourceType: string | null;
  ingestionTemplateId: string | null;
  /** Minted by LangWatch for itself; hides the key and keeps it out of customers' hands. */
  isSystemManaged?: boolean;
  /** The browser session minting a docs session key, so its sign-out revokes it. */
  createdByBrowserSessionId?: string | null;
  /** The person and the requesting key this key descends from (ADR-210). */
  lineageUserId?: string | null;
  lineageApiKeyId?: string | null;
  startsDisabled: boolean;
  grants: ApiKeyScope[];
};
export type ApiKeyUpdateRecord = {
  id: string;
  name?: string;
  description?: string | null;
  permissionMode?: string;
  grants?: ApiKeyScope[];
  revokedAt?: Instant | null;
  lastUsedAt?: Instant;
  hashedSecret?: string;
  lookupId?: string;
};

/** A key a suspension or a sweep revoked: enough to forget its answer and release its grants. */
export type SuspensionRevokedKey = Pick<ApiKeyRow, "id" | "organizationId" | "lookupId">;

/** What the hourly sweep names: one reserved key name, the instant it reads, and its marking. */
export type ExpiredKeySweepInput = {
  name: string;
  now: Instant;
  /** Only keys the system minted, for a name a customer key may also carry. */
  systemManagedOnly?: boolean;
};

/** One page of the revoked system keys a grant release walks. */
export type RevokedSystemKeyPage = {
  names: readonly string[];
  afterId: string | null;
  limit: number;
  now: Instant;
  /** Every revoked key when absent. */
  revokedSince?: Instant;
};

/** The sweep a reaper runs: revokes one name's elapsed keys and counts them. */
export interface ExpiredKeySweep {
  revokeExpiredByName(input: ExpiredKeySweepInput): Promise<number>;
}

/** What the auth path reads about a key's ancestor: whether it is live, its kind and its parent. */
export type KeyLiveness = {
  revokedAt: Instant | null;
  expiresAt: Instant | null;
  createdAt: Instant;
  name: string;
  isSystemManaged: boolean;
  parentApiKeyId: string | null;
};

/** Private persistence boundary for the API-key aggregate. */
export abstract class ApiKeyRepository {
  abstract create(input: ApiKeyCreateRecord): Promise<ApiKeyRow>;
  /**
   * Activates a key written revoked, unless something revoked it for a cause meanwhile.
   * @throws {ApiKeyAlreadyRevokedError} when a suspension or a revoke reached it first
   */
  abstract activate(input: { id: string }): Promise<ApiKeyRow>;
  abstract findByLookupId(input: { lookupId: string }): Promise<ApiKeyRow | null>;
  abstract findById(input: { id: string }): Promise<ApiKeyRow | null>;
  abstract findByIdInOrganization(input: {
    id: string;
    organizationId: string;
  }): Promise<ApiKeyRow | null>;
  abstract findForUser(input: { organizationId: string; userId: string }): Promise<ApiKeyRow[]>;
  abstract findForOrganization(input: { organizationId: string }): Promise<ApiKeyRow[]>;
  /** Every key of the organization, system and revoked ones included: live first, then newest. */
  abstract findEveryKeyInOrganization(input: {
    organizationId: string;
    limit: number;
  }): Promise<ApiKeyRow[]>;
  abstract update(input: ApiKeyUpdateRecord): Promise<ApiKeyRow>;
  /**
   * Marks a key revoked, keeping the FIRST cause ever recorded: the fence
   * on `revokedAt` stops a `"cap"` retirement from overwriting a `"user"`
   * revoke that already landed.
   */
  abstract revoke(input: {
    id: string;
    organizationId: string;
    cause: ApiKeyRevocationCause;
  }): Promise<ApiKeyRow>;
  /**
   * Suspension (ADR-209): revokes every live key the person owns, in any organization, and every
   * live key of the organizations named, fenced on `revokedAt` like `revoke`. Answers only the
   * keys this call revoked, so a rerun answers none.
   */
  abstract revokeForSuspension(input: {
    userId: string;
    organizationIds: readonly string[];
    cause: ApiKeyRevocationCause;
  }): Promise<SuspensionRevokedKey[]>;
  /**
   * Swaps a live key's secret for a new lookup id and hash, fenced on `revokedAt` like
   * `revoke`. Throws `ApiKeyAlreadyRevokedError` when no live key of that id is in the org.
   */
  abstract rotateSecret(input: {
    id: string;
    organizationId: string;
    lookupId: string;
    hashedSecret: string;
  }): Promise<ApiKeyRow>;
  abstract updateLastUsedAt(input: { id: string }): Promise<void>;
  abstract upgradeHash(input: { id: string; hashedSecret: string }): Promise<void>;
  /** The newest live ingest key of this source among keys the caller named. */
  abstract findIngestKey(input: {
    organizationId: string;
    apiKeyIds: readonly string[];
    sourceType: string;
  }): Promise<ApiKeyRow | null>;
  /** The live ingest keys among keys the caller named, newest first. */
  abstract findIngestKeys(input: {
    organizationId: string;
    apiKeyIds: readonly string[];
  }): Promise<ApiKeyRow[]>;
  /** The member's own live ingest keys, newest first. */
  abstract findIngestKeysForUser(input: {
    organizationId: string;
    userId: string;
  }): Promise<ApiKeyRow[]>;
  /**
   * Revokes every unrevoked key of one reserved name past expiry, cause `expired`, and answers the
   * keys it revoked. Cross-tenant by design (a fleet-wide sweep, not a request); which reserved
   * name to sweep is policy, so the name is a parameter.
   */
  abstract revokeExpiredByName(input: ExpiredKeySweepInput): Promise<SuspensionRevokedKey[]>;
  /**
   * One page of revoked keys the system minted under the names given, in id order after `afterId`,
   * leaving out a key still waiting for its activation at `now`; `revokedSince` keeps only keys
   * revoked from then on. Cross-tenant, like {@link revokeExpiredByName}.
   */
  abstract findRevokedSystemKeysAfter(input: RevokedSystemKeyPage): Promise<SuspensionRevokedKey[]>;
  /**
   * The live keys minted under one key, inside its organization. Bounded
   * by `organizationId` so the cascade goes through the ordinary tenancy
   * guard rather than a cross-tenant hatch.
   */
  abstract findLiveChildren(input: {
    parentApiKeyId: string;
    organizationId: string;
  }): Promise<{ id: string }[]>;
  /**
   * Whether one key is still usable, by id, without its bindings, and whether it is a docs
   * session key and since when. The auth path asks this about a key's parent on every request
   * presenting a session-minted key, so it reads only the columns that decide it.
   */
  abstract findLivenessById(input: { id: string }): Promise<KeyLiveness | null>;
  /**
   * One member's live keys of one system-managed name that the named browser sessions minted,
   * across every organization they belong to: sign-out knows the person, not the organization.
   */
  abstract findLiveBySessions(input: {
    userId: string;
    name: string;
    browserSessionIds: readonly string[];
  }): Promise<{ id: string; organizationId: string }[]>;
  /** An organization's unrevoked system-managed keys of one name made by `createdAtOrBefore`. */
  abstract findLiveSystemManagedByName(input: {
    organizationId: string;
    name: string;
    createdAtOrBefore: Instant;
  }): Promise<{ id: string }[]>;
  /** One organization's unrevoked CLI login keys past their session at `now`. */
  abstract findElapsedLoginKeys(input: {
    organizationId: string;
    now: Instant;
  }): Promise<{ id: string; userId: string | null; organizationId: string }[]>;
  /**
   * Every organization's unrevoked CLI login keys elapsed at `before`.
   * Cross-tenant, like {@link revokeExpiredByName}: only the scheduled sweep
   * calls it. A key with no expiry (minted before device metadata) is excluded.
   */
  abstract sweepElapsedLoginKeys(input: {
    before: Instant;
  }): Promise<{ id: string; userId: string | null; organizationId: string }[]>;
  /** One organization's unrevoked CLI login keys that carry an expiry. */
  abstract findLiveLoginKeys(input: {
    organizationId: string;
  }): Promise<{ id: string; createdAt: Instant; expiresAt: Instant }[]>;
  /** Moves an unrevoked key's expiry, whoever owns it: a policy change, not a refresh. */
  abstract lowerLoginKeyExpiry(input: {
    id: string;
    organizationId: string;
    expiresAt: Instant;
  }): Promise<void>;
  /**
   * Moves a live CLI login key's expiry with its session, so an inactive
   * session is still retired by the hourly sweep. A key already revoked is
   * left alone, so a refresh racing a revoke can't resurrect it.
   */
  abstract extendLoginKeyExpiry(input: {
    id: string;
    organizationId: string;
    userId: string;
    expiresAt: Instant;
  }): Promise<void>;
}
