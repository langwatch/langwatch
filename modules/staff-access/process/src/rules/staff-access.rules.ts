/**
 * Staff access's pure decisions (ADR-202): lifetimes, the token shape, the canonical hash a
 * passkey approves, which approvals need the organization name typed, and the shown status.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import type { AccountSuspensionBasis } from "@langwatch/account-suspension-contract";
import {
  STAFF_ACCESS_BAN_DOMAIN_SCOPE,
  STAFF_ACCESS_COPY_SCOPES,
  STAFF_ACCESS_FEATURE_FLAG_RULE_SCOPE,
  STAFF_ACCESS_LEASE_SCOPE,
  STAFF_ACCESS_PLUS_DOMAIN_SCOPE,
  STAFF_ACCESS_SUSPEND_SCOPE,
  staffCopyGrant,
  type StaffAccessScope,
} from "@langwatch/authz-contract";
import {
  leaseLengthText,
  STAFF_ACCESS_LEASE_LIMITS,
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
/** How long a revoked agent stays listed on the agents page with its Revoked badge. */
export const STAFF_ACCESS_REVOKED_REQUESTER_LISTED_MS = 7 * 24 * 60 * 60 * 1000;
export const STAFF_ACCESS_REQUESTS_PER_HOUR = 5;
export const STAFF_ACCESS_RATE_WINDOW_MS = 60 * 60 * 1000;
/** How far back the console lists sessions. */
export const STAFF_ACCESS_RECENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export const STAFF_ACCESS_ENROL_PURPOSE = "enrol";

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
    scopes.includes(STAFF_ACCESS_BAN_DOMAIN_SCOPE) ||
    scopes.includes(STAFF_ACCESS_PLUS_DOMAIN_SCOPE) ||
    scopes.includes(STAFF_ACCESS_LEASE_SCOPE) ||
    scopes.includes(STAFF_ACCESS_FEATURE_FLAG_RULE_SCOPE)
  );
}

/** The one rule a `platform:feature-flag-rule` request writes, as signed (ADR-222). */
export type FeatureFlagRuleTarget = Readonly<{
  flagKey: string;
  enabled: boolean;
  /** Sorted, each once. */
  organizationIds: readonly string[];
}>;

/** What a row signed about feature flags: one rule, or none for every other request. */
export type SignedFeatureFlagRule =
  | Readonly<{ kind: "none" }>
  | Readonly<{ kind: "rule"; rule: FeatureFlagRuleTarget }>;

export function signedFeatureFlagRuleOf(
  row: Pick<
    StaffAccessRequestRow,
    "featureFlagKey" | "featureFlagEnabled" | "featureFlagOrganizationIds"
  >,
): SignedFeatureFlagRule {
  if (row.featureFlagKey === null || row.featureFlagEnabled === null) return { kind: "none" };
  if (row.featureFlagOrganizationIds.length === 0) return { kind: "none" };
  return {
    kind: "rule",
    rule: {
      flagKey: row.featureFlagKey,
      enabled: row.featureFlagEnabled,
      organizationIds: row.featureFlagOrganizationIds,
    },
  };
}

/** Whether a call names exactly the signed rule: the flag, the value and the same organizations. */
export function sameFeatureFlagRule({
  signed,
  asked,
}: {
  signed: FeatureFlagRuleTarget;
  asked: Readonly<{ flagKey: string; enabled: boolean; organizationIds: readonly string[] }>;
}): boolean {
  const given = new Set(asked.organizationIds);
  return (
    asked.flagKey === signed.flagKey &&
    asked.enabled === signed.enabled &&
    given.size === signed.organizationIds.length &&
    signed.organizationIds.every((id) => given.has(id))
  );
}

/** How long a redeemed session lives: a lease its signed length, every other session an hour. */
export function sessionTtlMsOf(row: Readonly<{ leaseMinutes: number | null }>): number {
  return row.leaseMinutes === null ? STAFF_ACCESS_SESSION_TTL_MS : row.leaseMinutes * 60 * 1000;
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
  /** The domains a plus-address request names (ADR-221); left out of the hash when none. */
  plusAddressDomains: readonly string[];
  /** That request's change, `allow` or `remove`; left out of the hash when null. */
  plusAddressChange: string | null;
  /** A lease's length (ADR-219); left out of the hash for every other request. */
  leaseMinutes: number | null;
  /** The flag rule a feature flag request writes (ADR-222); left out of the hash when none. */
  featureFlagRule: FeatureFlagRuleTarget | null;
  reason: string;
  machine: string;
  requestIp: string | null;
  codeChallenge: string;
  spendApproved: boolean;
  expiresAt: string;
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
    ...(fields.plusAddressDomains.length === 0
      ? {}
      : { plusAddressDomains: fields.plusAddressDomains.toSorted() }),
    ...(fields.plusAddressChange === null ? {} : { plusAddressChange: fields.plusAddressChange }),
    ...(fields.leaseMinutes === null ? {} : { leaseMinutes: fields.leaseMinutes }),
    ...(fields.featureFlagRule === null
      ? {}
      : {
          featureFlagRule: [
            fields.featureFlagRule.flagKey,
            fields.featureFlagRule.enabled,
            fields.featureFlagRule.organizationIds.toSorted(),
          ],
        }),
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

/** The mail lines naming what a request reaches: its organization, domains, lease or flag rule. */
export function organizationLines(
  row: Readonly<{
    organizationName: string | null;
    bannedDomains: readonly string[];
    plusAddressDomains: readonly string[];
    plusAddressChange: string | null;
    leaseMinutes: number | null;
    featureFlagKey: string | null;
    featureFlagEnabled: boolean | null;
    featureFlagOrganizationIds: string[];
  }>,
): {
  label: string;
  value: string;
}[] {
  const { organizationName, bannedDomains, plusAddressDomains, plusAddressChange, leaseMinutes } =
    row;
  const signed = signedFeatureFlagRuleOf(row);
  if (signed.kind === "rule") {
    const { rule } = signed;
    return [
      {
        label: "Feature flag to set",
        value: `${rule.flagKey}: ${rule.enabled ? "on" : "off"}`,
      },
      {
        label: `Organizations (${rule.organizationIds.length})`,
        value: rule.organizationIds.join(", "),
      },
    ];
  }
  if (leaseMinutes !== null) {
    return [
      { label: "Organization", value: "None directly. The lease reaches new accounts." },
      { label: "Lease", value: `${leaseLengthText(leaseMinutes)}, from when the agent starts it` },
    ];
  }
  if (plusAddressDomains.length > 0) {
    return [
      {
        label: "Organization",
        value: "None. Plus-address domains apply to new sign-ups across the installation.",
      },
      {
        label:
          plusAddressChange === "remove"
            ? "Stop letting plus addresses share an inbox on these domains"
            : "Let plus addresses share an inbox on these domains",
        value: plusAddressDomains.join(", "),
      },
    ];
  }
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
  const stored = Buffer.from(hashed, "hex");
  const candidate = Buffer.from(hashSecret(secret), "hex");
  return stored.length === candidate.length && timingSafeEqual(stored, candidate);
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

/** Whether a requester is still listed: live, or revoked no more than seven days before `at`. */
export function isRequesterListed({
  revokedAt,
  at,
}: {
  revokedAt: Instant | null;
  at: Instant;
}): boolean {
  if (revokedAt === null) return true;
  const hiddenFrom = later({ at: revokedAt, ms: STAFF_ACCESS_REVOKED_REQUESTER_LISTED_MS });
  return Temporal.Instant.compare(at, hiddenFrom) <= 0;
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
    plusAddressDomains?: readonly string[] | undefined;
    plusAddressChange?: string | undefined;
    leaseMinutes?: number | undefined;
    featureFlagRule?:
      | Readonly<{ flagKey: string; enabled: boolean; organizationIds: readonly string[] }>
      | undefined;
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
    plusAddressDomains: [...(body.plusAddressDomains ?? [])],
    plusAddressChange: body.plusAddressChange ?? null,
    leaseMinutes: body.scopes.includes(STAFF_ACCESS_LEASE_SCOPE)
      ? (body.leaseMinutes ?? STAFF_ACCESS_LEASE_LIMITS.defaultMinutes)
      : null,
    featureFlagKey: body.featureFlagRule?.flagKey ?? null,
    featureFlagEnabled: body.featureFlagRule?.enabled ?? null,
    featureFlagOrganizationIds: [...(body.featureFlagRule?.organizationIds ?? [])].toSorted(),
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
}: {
  row: StaffAccessRequestRow;
  spendApproved: boolean;
  subjectBases: readonly SubjectBasis[];
}): StaffAccessApprovalFields {
  const signedFlagRule = signedFeatureFlagRuleOf(row);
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
    plusAddressDomains: row.plusAddressDomains,
    plusAddressChange: row.plusAddressChange,
    leaseMinutes: row.leaseMinutes,
    featureFlagRule: signedFlagRule.kind === "rule" ? signedFlagRule.rule : null,
    reason: row.reason,
    machine: row.machine,
    requestIp: row.requestIp,
    codeChallenge: row.codeChallenge,
    spendApproved,
    expiresAt: isoText(row.expiresAt),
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
