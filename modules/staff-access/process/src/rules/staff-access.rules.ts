/**
 * Staff access's pure decisions (ADR-202): lifetimes, the token shape, the canonical hash a
 * passkey approves, which approvals need the organization name typed, and the shown status.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import type { AccountSuspensionBasis } from "@langwatch/account-suspension-contract";
import {
  STAFF_ACCESS_BAN_DOMAIN_SCOPE,
  STAFF_ACCESS_COPY_SCOPES,
  STAFF_ACCESS_SUSPEND_SCOPE,
  staffCopyGrant,
  type StaffAccessScope,
} from "@langwatch/authz-contract";
import {
  type StaffAccessSessionView,
  StaffAccessAlreadyRedeemedError,
  StaffAccessRequestExpiredError,
  StaffAccessRequestNotApprovedError,
  StaffAccessRequestNotPendingError,
  type StaffAccessRequestStatus,
} from "@langwatch/staff-access-contract";
import { type Instant, Temporal, toEpochMs } from "@langwatch/time";

import type { StaffAccessRequestRow } from "../repositories/staff-access.repository.ts";

export const STAFF_ACCESS_REQUEST_TTL_MS = 2 * 60 * 60 * 1000;
export const STAFF_ACCESS_SESSION_TTL_MS = 60 * 60 * 1000;
export const STAFF_ACCESS_REQUESTER_TTL_MS = 90 * 24 * 60 * 60 * 1000;
export const STAFF_ACCESS_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const STAFF_ACCESS_REQUESTS_PER_HOUR = 5;
export const STAFF_ACCESS_RATE_WINDOW_MS = 60 * 60 * 1000;
/** How far back the console lists sessions. */
export const STAFF_ACCESS_RECENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export const STAFF_ACCESS_ENROL_PURPOSE = "enrol";
export const STAFF_ACCESS_MARK_PASSKEY_PURPOSE = "mark-approval-passkey";
/** How old the marked passkey must be before it approves anything (ADR-202, 2026-12-04). */
export const STAFF_ACCESS_APPROVAL_PASSKEY_MIN_AGE_MS = 24 * 60 * 60 * 1000;

/** The challenge store's purpose for one request's approval ceremonies. */
export function approvalPurposeOf(requestId: string): string {
  return `approve:${requestId}`;
}

/**
 * Whether a passkey may approve this request: it must be registered before the request was
 * made and at least a day before now. `usableFrom` is when the age rule passes; a passkey
 * newer than the request needs a new request made after that.
 */
export function approvalPasskeyStanding({
  passkeyCreatedAt,
  requestCreatedAt,
  at,
}: {
  passkeyCreatedAt: Instant;
  requestCreatedAt: Instant;
  at: Instant;
}):
  | { standing: "may_approve" }
  | { standing: "too_new" | "newer_than_request"; usableFrom: Instant } {
  const usableFrom = later({ at: passkeyCreatedAt, ms: STAFF_ACCESS_APPROVAL_PASSKEY_MIN_AGE_MS });
  if (Temporal.Instant.compare(passkeyCreatedAt, requestCreatedAt) >= 0) {
    return { standing: "newer_than_request", usableFrom };
  }
  if (Temporal.Instant.compare(usableFrom, at) > 0) return { standing: "too_new", usableFrom };
  return { standing: "may_approve" };
}

/** How the usage answer tells UI from API use, for the agent reading it. */
export const STAFF_ACCESS_USAGE_CLASSIFICATION =
  "Coding agent sessions, gateway requests and traces arrive over the API (SDKs, the CLI, coding " +
  "agent hooks and the gateway), so they measure API use. API key last-used times say which keys " +
  "still call. membersSignedIn counts members holding a live browser session, which is UI use. " +
  "An organization with API figures and no signed-in members uses LangWatch through the API only.";

/** Whether the request is one side of an organization copy. */
export function isCopySide(scopes: readonly StaffAccessScope[]): boolean {
  return scopes.some((scope) => STAFF_ACCESS_COPY_SCOPES.includes(scope));
}

/**
 * Whether the session gets an organization key: content and support drive the public API as
 * the customer would. `org:metadata` alone reaches the organization only through functions.
 */
export function mintsOrganizationKey(scopes: readonly StaffAccessScope[]): boolean {
  return scopes.includes("org:content") || scopes.includes("org:support");
}

/** Whether the session gets an ops token: `ops:read`, any approved function, or a copy side. */
export function mintsOpsToken({
  scopes,
  functions,
}: {
  scopes: readonly StaffAccessScope[];
  functions: readonly string[];
}): boolean {
  return (
    scopes.includes("ops:read") ||
    functions.length > 0 ||
    isCopySide(scopes) ||
    scopes.includes(STAFF_ACCESS_SUSPEND_SCOPE) ||
    scopes.includes(STAFF_ACCESS_BAN_DOMAIN_SCOPE)
  );
}

/** Support writes as "LangWatch Support"; anything else reads as "LangWatch Staff Read". */
export function staffKeyKindOf(scopes: readonly StaffAccessScope[]): "support" | "read" {
  return scopes.includes("org:support") ? "support" : "read";
}

/** Content, support and a copy always need the name typed, with or without spend. */
export function typedNameRequired({
  scopes,
}: {
  scopes: readonly StaffAccessScope[];
  spendApproved: boolean;
}): boolean {
  return scopes.includes("org:content") || scopes.includes("org:support") || isCopySide(scopes);
}

export function organizationNameMatches({
  typed,
  actual,
}: {
  typed: string | undefined;
  actual: string | null;
}): boolean {
  return actual !== null && typed !== undefined && typed.trim() === actual.trim();
}

/** A person's suspension as the suspension module reads it; opaque here, compared whole. */
export type SubjectBasis = AccountSuspensionBasis;

/** Exactly what the approval page shows and the operator chose, signed by the passkey. */
export type StaffAccessApprovalFields = Readonly<{
  requestId: string;
  scopes: readonly string[];
  functions: readonly string[];
  organizationId: string | null;
  organizationName: string | null;
  /** A copy side's other organization; left out of the hash when there is none. */
  counterpartOrganizationId: string | null;
  counterpartOrganizationName: string | null;
  /** What a copy target may create; left out of the hash when empty. */
  copyGrant: readonly string[];
  /** The people a suspend request names (ADR-209); left out of the hash when there are none. */
  subjectUserIds: readonly string[];
  /** Each named person's suspension basis when signed (ADR-209 decision 12); none: left out. */
  subjectBases: readonly SubjectBasis[];
  /** The domains a ban-domain request names (ADR-218); left out of the hash when there are none. */
  bannedDomains: readonly string[];
  reason: string;
  machine: string;
  requestIp: string | null;
  codeChallenge: string;
  spendApproved: boolean;
  expiresAt: string;
  /** The ceremony's single-use nonce; null only for approvals signed before nonces existed. */
  nonce: string | null;
}>;

/** base64url(SHA-256(canonical JSON)): keys sorted, scopes and functions sorted, nothing else. */
export function approvalChallengeOf(fields: StaffAccessApprovalFields): string {
  const canonical = {
    codeChallenge: fields.codeChallenge,
    ...(fields.copyGrant.length > 0 ? { copyGrant: fields.copyGrant.toSorted() } : {}),
    ...(fields.counterpartOrganizationId === null
      ? {}
      : {
          counterpartOrganizationId: fields.counterpartOrganizationId,
          counterpartOrganizationName: fields.counterpartOrganizationName,
        }),
    expiresAt: fields.expiresAt,
    functions: fields.functions.toSorted(),
    machine: fields.machine,
    ...(fields.nonce === null ? {} : { nonce: fields.nonce }),
    organizationId: fields.organizationId,
    organizationName: fields.organizationName,
    reason: fields.reason,
    requestId: fields.requestId,
    requestIp: fields.requestIp,
    scopes: fields.scopes.toSorted(),
    spendApproved: fields.spendApproved,
    ...(fields.subjectUserIds.length === 0
      ? {}
      : { subjectUserIds: fields.subjectUserIds.toSorted() }),
    ...(fields.subjectBases.length === 0
      ? {}
      : {
          subjectBases: fields.subjectBases
            .map(({ userId, basis, liftUnfinished }) => [userId, basis, liftUnfinished] as const)
            .toSorted(([a], [b]) => (a < b ? -1 : 1)),
        }),
    ...(fields.bannedDomains.length === 0
      ? {}
      : { bannedDomains: fields.bannedDomains.toSorted() }),
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("base64url");
}

/** The mail lines naming the accounts a suspend request suspends. */
export function namedTargetLines({
  subjects,
}: {
  subjects: readonly string[];
}): { label: string; value: string }[] {
  return subjects.length > 0 ? [{ label: "Accounts to suspend", value: subjects.join(", ") }] : [];
}

/** What the other operators are told about an approval. */
export function approvedNoticeLines({
  row,
  spendApproved,
}: {
  row: StaffAccessRequestRow;
  spendApproved: boolean;
}): { label: string; value: string }[] {
  return [
    ...organizationLines(row),
    { label: "Scopes", value: row.scopes.join(", ") },
    ...(row.functions.length > 0 ? [{ label: "Functions", value: row.functions.join(", ") }] : []),
    ...(row.counterpartOrganizationName
      ? [{ label: "Other organization of the copy", value: row.counterpartOrganizationName }]
      : []),
    { label: "Reason", value: row.reason },
    { label: "Machine", value: row.machine },
    { label: "Runs that spend allowed", value: spendApproved ? "Yes" : "No" },
  ];
}

/** The mail lines naming where a request reaches: its organization, or the domains it bans. */
export function organizationLines({
  organizationName,
  bannedDomains,
}: Readonly<{ organizationName: string | null; bannedDomains: readonly string[] }>): {
  label: string;
  value: string;
}[] {
  if (bannedDomains.length === 0) {
    return [{ label: "Organization", value: organizationName ?? "None (ops read only)" }];
  }
  return [
    { label: "Organization", value: "None. A ban refuses new sign-ups across the installation." },
    { label: "Sign-up domains to ban", value: bannedDomains.join(", ") },
  ];
}

/** The PKCE S256 transform of a verifier. */
export function pkceChallengeOf(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/** Whether the verifier's S256 transform is the stored challenge, compared in constant time. */
export function pkceVerifierMatches({
  verifier,
  challenge,
}: {
  verifier: string;
  challenge: string;
}): boolean {
  return sameInConstantTime({ a: pkceChallengeOf(verifier), b: challenge });
}

/** Text equality whose time does not depend on where two equal-length values differ. */
export function sameInConstantTime({ a, b }: { a: string; b: string }): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

/** A fresh `<prefix><lookupId>_<secret>` token with the hash stored for it. */
export function mintToken(prefix: string): {
  token: string;
  lookupId: string;
  hashedSecret: string;
} {
  const lookupId = randomBytes(12).toString("base64url").replace(/[-_]/g, "x");
  const secret = randomBytes(32).toString("base64url");
  return { token: `${prefix}${lookupId}_${secret}`, lookupId, hashedSecret: hashSecret(secret) };
}

/** The lookup id and secret of a token carrying `prefix`, or undefined for any other shape. */
export function parseToken({
  token,
  prefix,
}: {
  token: string | null;
  prefix: string;
}): { lookupId: string; secret: string } | undefined {
  if (!token?.startsWith(prefix)) return undefined;
  const body = token.slice(prefix.length);
  const separator = body.indexOf("_");
  if (separator <= 0 || separator === body.length - 1) return undefined;
  return { lookupId: body.slice(0, separator), secret: body.slice(separator + 1) };
}

export function hashSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

export function secretMatches({ secret, hashed }: { secret: string; hashed: string }): boolean {
  return sameInConstantTime({ a: hashSecret(secret), b: hashed });
}

/** A fresh base64url challenge for a passkey ceremony. */
export function freshChallenge(): string {
  return randomBytes(32).toString("base64url");
}

/** The status a reader sees: an undecided request or a session past its time reads `expired`. */
export function shownStatus({
  status,
  expiresAt,
  accessExpiresAt,
  at,
}: {
  status: string;
  expiresAt: Instant;
  accessExpiresAt: Instant | null;
  at: Instant;
}): StaffAccessRequestStatus {
  const undecided = status === "pending" || status === "approved";
  if (undecided && hasPassed({ moment: expiresAt, at })) return "expired";
  const sessionOver = accessExpiresAt !== null && hasPassed({ moment: accessExpiresAt, at });
  if (status === "redeemed" && sessionOver) return "expired";
  return status as StaffAccessRequestStatus;
}

/** The challenge a WebAuthn assertion was made over, from its client data; "" when unreadable. */
export function assertionChallengeOf({ clientDataJSON }: { clientDataJSON: string }): string {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(clientDataJSON, "base64url").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null || !("challenge" in parsed)) return "";
    return typeof parsed.challenge === "string" ? parsed.challenge : "";
  } catch {
    return "";
  }
}

/** Millisecond ISO text, the shape every staff access answer carries. */
export function isoText(at: Instant): string {
  return at.toString({ smallestUnit: "millisecond" });
}

/** Whether `moment` is at or before `at`. */
export function hasPassed({ moment, at }: { moment: Instant; at: Instant }): boolean {
  return Temporal.Instant.compare(moment, at) <= 0;
}

/** `at` moved forward by `ms` milliseconds. */
export function later({ at, ms }: { at: Instant; ms: number }): Instant {
  return at.add({ milliseconds: ms });
}

/** The request fields the pending and redeemable checks read. */
type DecisionRow = Readonly<{
  status: string;
  expiresAt: Instant;
  redeemedAt: Instant | null;
}>;

/** @throws when the request is no longer pending or its two hours passed */
export function assertPending({ row, at }: { row: DecisionRow; at: Instant }): void {
  if (row.status !== "pending") throw new StaffAccessRequestNotPendingError();
  if (hasPassed({ moment: row.expiresAt, at })) throw new StaffAccessRequestExpiredError();
}

/** @throws when the request was redeemed, lapsed or is not approved */
export function assertRedeemable({ row, at }: { row: DecisionRow; at: Instant }): void {
  if (row.redeemedAt !== null || row.status === "redeemed") {
    throw new StaffAccessAlreadyRedeemedError();
  }
  const undecidedOrApproved = row.status === "pending" || row.status === "approved";
  if (undecidedOrApproved && hasPassed({ moment: row.expiresAt, at }))
    throw new StaffAccessRequestExpiredError();
  if (row.status !== "approved") throw new StaffAccessRequestNotApprovedError();
}

type NamedOrganization = Readonly<{ id: string; name: string }> | null;

/** A new pending request: what the agent asked for, nothing decided yet. */
export function pendingRequestRow({
  id,
  requesterId,
  ownerUserId,
  body,
  functions,
  organization,
  counterpart,
  ipAddress,
  at,
}: {
  id: string;
  requesterId: string;
  ownerUserId: string;
  body: Readonly<{
    scopes: readonly string[];
    reason: string;
    codeChallenge: string;
    machine: string;
    subjectUserIds?: readonly string[] | undefined;
    bannedDomains?: readonly string[] | undefined;
  }>;
  functions: readonly string[];
  organization: NamedOrganization;
  counterpart: NamedOrganization;
  ipAddress: string | null;
  at: Instant;
}): StaffAccessRequestRow {
  return {
    id,
    requesterId,
    ownerUserId,
    scopes: [...body.scopes],
    functions: [...functions],
    organizationId: organization?.id ?? null,
    organizationName: organization?.name ?? null,
    counterpartOrganizationId: counterpart?.id ?? null,
    counterpartOrganizationName: counterpart?.name ?? null,
    copyGrant: staffCopyGrant(body.scopes),
    subjectUserIds: [...(body.subjectUserIds ?? [])],
    bannedDomains: [...(body.bannedDomains ?? [])],
    reason: body.reason,
    codeChallenge: body.codeChallenge,
    machine: body.machine,
    requestIp: ipAddress,
    status: "pending",
    expiresAt: later({ at, ms: STAFF_ACCESS_REQUEST_TTL_MS }),
    approvedAt: null,
    spendApproved: false,
    approvalCredentialId: null,
    approvalSignature: null,
    signedHash: null,
    approvalNonce: null,
    redeemedAt: null,
    pinnedIp: null,
    apiKeyId: null,
    hashedOpsToken: null,
    opsTokenLookupId: null,
    accessExpiresAt: null,
    revokedAt: null,
    revokedByUserId: null,
    revokeCause: null,
    endAuditedAt: null,
    createdAt: at,
  };
}

/** What the passkey signs for one request and the operator's spend choice. */
export function approvalFieldsOf({
  row,
  spendApproved,
  subjectBases,
  nonce,
}: {
  row: StaffAccessRequestRow;
  spendApproved: boolean;
  subjectBases: readonly SubjectBasis[];
  nonce: string | null;
}): StaffAccessApprovalFields {
  return {
    requestId: row.id,
    scopes: row.scopes,
    functions: row.functions,
    organizationId: row.organizationId,
    organizationName: row.organizationName,
    counterpartOrganizationId: row.counterpartOrganizationId,
    counterpartOrganizationName: row.counterpartOrganizationName,
    copyGrant: row.copyGrant,
    subjectUserIds: row.subjectUserIds,
    subjectBases,
    bannedDomains: row.bannedDomains,
    reason: row.reason,
    machine: row.machine,
    requestIp: row.requestIp,
    codeChallenge: row.codeChallenge,
    spendApproved,
    expiresAt: isoText(row.expiresAt),
    nonce,
  };
}

/** The operator's own requests that are pending and not yet past their window. */
export function awaitingApproval({
  sessions,
  userId,
  at,
}: {
  sessions: readonly StaffAccessSessionView[];
  userId: string;
  at: Instant;
}): StaffAccessSessionView[] {
  return sessions.filter(
    (view) =>
      view.status === "pending" &&
      view.ownerUserId === userId &&
      toEpochMs(view.expiresAt) > at.epochMilliseconds,
  );
}
