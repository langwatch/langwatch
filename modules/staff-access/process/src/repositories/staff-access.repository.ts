/**
 * Staff access's owned state (ADR-202): enrolled agents, passkey challenges, requests and the
 * sessions they become, and the call trail. Every claim (`claimApproval`, `redeem`, `revoke`) is
 * one conditional UPDATE, so of two racing callers exactly one wins.
 */
import type { Instant } from "@langwatch/time";

export type StaffAccessRequesterRow = Readonly<{
  id: string;
  ownerUserId: string;
  name: string;
  lookupId: string;
  hashedSecret: string;
  expiresAt: Instant;
  revokedAt: Instant | null;
  lastUsedAt: Instant | null;
  createdAt: Instant;
}>;

export type StaffAccessChallengeRow = Readonly<{
  id: string;
  userId: string;
  purpose: string;
  challenge: string;
  expiresAt: Instant;
  usedAt: Instant | null;
  createdAt: Instant;
}>;

export type StaffAccessRequestRow = Readonly<{
  id: string;
  requesterId: string;
  ownerUserId: string;
  scopes: string[];
  /** The ops functions the approval names, sorted. */
  functions: string[];
  organizationId: string | null;
  organizationName: string | null;
  counterpartOrganizationId: string | null;
  counterpartOrganizationName: string | null;
  /** What a copy target may create, fixed when the request was made; empty otherwise. */
  copyGrant: string[];
  /** The people an `account:suspend` request names; empty for every other request. */
  subjectUserIds: string[];
  /** The domains a `signup:ban-domain` request names, canonical; empty for every other request. */
  bannedDomains: string[];
  /** The domains a `signup:allow-plus-domain` request names, canonical; empty otherwise. */
  plusAddressDomains: string[];
  /** That request's change, `allow` or `remove`; null for every other request. */
  plusAddressChange: string | null;
  /** How long an `ops:lease` lasts from its redeem (ADR-219); null for every other request. */
  leaseMinutes: number | null;
  /** The flag a `platform:feature-flag-rule` request sets (ADR-222); null for every other. */
  featureFlagKey: string | null;
  /** The value it sets the flag to for its organizations; null for every other request. */
  featureFlagEnabled: boolean | null;
  /** The organizations it names, sorted; empty for every other request. */
  featureFlagOrganizationIds: string[];
  reason: string;
  codeChallenge: string;
  machine: string;
  requestIp: string | null;
  status: string;
  expiresAt: Instant;
  approvedAt: Instant | null;
  spendApproved: boolean;
  approvalCredentialId: string | null;
  approvalSignature: string | null;
  signedHash: string | null;
  redeemedAt: Instant | null;
  pinnedIp: string | null;
  apiKeyId: string | null;
  /** The temporary project keys this session's calls minted; revoked with the session. */
  projectApiKeyIds: string[];
  hashedOpsToken: string | null;
  opsTokenLookupId: string | null;
  accessExpiresAt: Instant | null;
  revokedAt: Instant | null;
  revokedByUserId: string | null;
  revokeCause: string | null;
  endAuditedAt: Instant | null;
  createdAt: Instant;
}>;

export type StaffAccessEventRow = Readonly<{
  id: string;
  requestId: string;
  at: Instant;
  method: string;
  path: string;
  operation: string;
  /** The ops function called, its input as JSON, and how many rows it answered. */
  functionName: string | null;
  functionInput: string | null;
  rowCount: number | null;
  permissions: string[];
  organizationId: string | null;
  projectId: string | null;
  status: number | null;
  errorCode: string | null;
  durationMs: number | null;
  ipAddress: string | null;
  userAgent: string | null;
}>;

/** One object an organization copy made: which source object became which target object. */
export type StaffAccessCopyLedgerRow = Readonly<{
  id: string;
  requestId: string;
  sourceOrganizationId: string;
  targetOrganizationId: string;
  kind: string;
  sourceId: string;
  /** Null while the copy of this source is reserved and its target is not made yet. */
  targetId: string | null;
  sourceProjectId: string;
  targetProjectId: string | null;
  /** Why a made target is short of its source (a prompt missing later versions); else null. */
  incomplete: string | null;
  createdAt: Instant;
}>;

export interface StaffAccessRequesterRepository {
  create(row: StaffAccessRequesterRow): Promise<void>;
  findByLookupId(input: { lookupId: string }): Promise<StaffAccessRequesterRow[]>;
  findById(input: { id: string }): Promise<StaffAccessRequesterRow[]>;
  findByOwner(input: { ownerUserId: string }): Promise<StaffAccessRequesterRow[]>;
  touch(input: { id: string; at: Instant }): Promise<void>;
  /** Revokes one of the owner's live requesters; false when there was none. */
  revoke(input: { id: string; ownerUserId: string; at: Instant }): Promise<boolean>;
}

export interface StaffAccessChallengeRepository {
  create(row: StaffAccessChallengeRow): Promise<void>;
  /** The person's unused, unexpired challenges for one purpose, newest first. */
  findOpen(input: {
    userId: string;
    purpose: string;
    at: Instant;
  }): Promise<StaffAccessChallengeRow[]>;
  /** Spends one challenge; false when it was already spent. */
  claim(input: { id: string; at: Instant }): Promise<boolean>;
}

export type StaffAccessApproval = Readonly<{
  id: string;
  at: Instant;
  spendApproved: boolean;
  credentialId: string;
  signature: string;
  signedHash: string;
}>;

export type StaffAccessRedemption = Readonly<{
  id: string;
  requesterId: string;
  at: Instant;
  pinnedIp: string | null;
  accessExpiresAt: Instant;
}>;

export interface StaffAccessRequestRepository {
  create(row: StaffAccessRequestRow): Promise<void>;
  countSince(input: { requesterId: string; since: Instant }): Promise<number>;
  findById(input: { id: string }): Promise<StaffAccessRequestRow[]>;
  findByApiKeyId(input: { apiKeyId: string }): Promise<StaffAccessRequestRow[]>;
  findByOpsTokenLookupId(input: { lookupId: string }): Promise<StaffAccessRequestRow[]>;
  /** Created since `since`, newest first, at most `limit`. */
  findRecent(input: { since: Instant; limit: number }): Promise<StaffAccessRequestRow[]>;
  /** Pending, approving, approved or redeemed, not revoked, and not past its window. */
  findLive(input: { at: Instant }): Promise<StaffAccessRequestRow[]>;
  /**
   * Ends the customer has not been told of yet: a redeemed session past its hour, or a revoked
   * request that was approved. Oldest first.
   */
  findEndedUnaudited(input: { at: Instant; limit: number }): Promise<StaffAccessRequestRow[]>;
  /**
   * pending -> approving while unexpired; false when another decision or the clock won. An
   * approving request is never redeemable: it stands only once its audit row exists.
   */
  claimApproval(input: StaffAccessApproval): Promise<boolean>;
  /** approving -> approved once the customer's audit row exists; false when it was revoked. */
  confirmApproval(input: { id: string; at: Instant }): Promise<boolean>;
  /** pending -> revoked by its own requester; false when it was not pending. */
  withdraw(input: { id: string; requesterId: string; at: Instant }): Promise<boolean>;
  /** pending -> denied; false when it was not pending. */
  deny(input: { id: string; at: Instant }): Promise<boolean>;
  /** approved -> redeemed once, by its own requester, while unexpired. */
  redeem(input: StaffAccessRedemption): Promise<boolean>;
  attachCredentials(input: {
    id: string;
    apiKeyId: string | null;
    hashedOpsToken: string | null;
    opsTokenLookupId: string | null;
  }): Promise<void>;
  /** Appends one minted project key id to the session, whatever its state. */
  attachProjectApiKey(input: { id: string; apiKeyId: string }): Promise<void>;
  /**
   * pending, approving, approved or redeemed -> revoked, once. False once the hour ran out: the
   * sweep records a natural end. The end audit is marked separately, after its row is written.
   */
  revoke(input: {
    id: string;
    at: Instant;
    byUserId: string | null;
    cause: string;
  }): Promise<boolean>;
  /** Marks a request's end as told to the customer; false when it already was. */
  markEndAudited(input: { id: string; at: Instant }): Promise<boolean>;
}

export interface StaffAccessEventRepository {
  create(row: StaffAccessEventRow): Promise<void>;
  finish(input: {
    id: string;
    status: number;
    errorCode: string | null;
    durationMs: number;
    rowCount?: number;
    /** The project the call answered for, once it is known to be the organization's. */
    projectId?: string;
  }): Promise<void>;
  findByRequest(input: { requestId: string }): Promise<StaffAccessEventRow[]>;
  /** A request's calls of these functions written since `since` and not finished. */
  findUnfinished(input: {
    requestId: string;
    functionNames: readonly string[];
    since: Instant;
  }): Promise<StaffAccessEventRow[]>;

  /**
   * Writes the trail row only while the targets its request's calls of the same operation named
   * since `since`, plus this row's `rowCount`, stay within `cap` (ADR-219, decision 5). Two writes
   * at once are serialised on the request row, so they cannot both take the last slot.
   */
  createWithinCap(input: {
    row: StaffAccessEventRow;
    since: Instant;
    cap: number;
  }): Promise<boolean>;
}

export interface StaffAccessCopyLedgerRepository {
  /** Every object earlier copies made from the source organization into the target one. */
  findForPair(input: {
    sourceOrganizationId: string;
    targetOrganizationId: string;
  }): Promise<StaffAccessCopyLedgerRow[]>;
  /** Reserves one source before its target is made; false when another copy holds it. */
  reserve(row: StaffAccessCopyLedgerRow): Promise<boolean>;
  /** Names the target a reservation made. */
  complete(input: {
    id: string;
    targetId: string;
    targetProjectId: string;
    incomplete: string | null;
  }): Promise<void>;
  /** Drops a reservation that made nothing; a completed row is never removed. */
  release(input: { id: string }): Promise<void>;
}
