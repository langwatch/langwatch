/**
 * What a time-boxed lease may act on (ADR-219, decision 4): pure decisions over facts the lease
 * service reads, so the guard that refuses a call and the one `signups.recent` shows are one.
 * Spec: modules/staff-access/specs/staff-access-lease.feature
 */
import type { HandledError } from "@langwatch/handled-error";
import { STAFF_ACCESS_LEASE_LIMITS } from "@langwatch/staff-access-contract";
import { type Instant, Temporal } from "@langwatch/time";

const HOUR_MS = 60 * 60 * 1000;

/** One organization the account belongs to, as the guard reads it; null where a read failed. */
export type LeaseOrganizationFacts = Readonly<{
  organizationId: string;
  /** Members other than the account, enabled, disabled or retired. */
  otherMembers: number | null;
  pendingInvites: number | null;
  subscriptions: number | null;
  planFree: boolean | null;
}>;

/** Another account on a domain, with the account guard's own verdict on it (no domain step). */
export type LeaseDomainAccount = Readonly<{ createdAt: Instant; verdict: string }>;

export type LeaseDomainFacts = Readonly<{
  accounts: readonly LeaseDomainAccount[];
  /** More accounts use the domain than were read. */
  more: boolean;
}>;

export type LeaseAccountFacts = Readonly<{
  /** Null for an unknown account. */
  createdAt: Instant | null;
  /** Suspended now, suspended and lifted, or never; a failed read counts as lifted. */
  suspension: "none" | "open" | "lifted";
  /** Null when the organizations could not be read. */
  organizations: readonly LeaseOrganizationFacts[] | null;
  /** An invite to its address is open in any organization; null when it could not be read. */
  invitedElsewhere: boolean | null;
  /** The other accounts on its email domain; a mail provider is skipped, a failed read unknown. */
  emailDomain: LeaseDomainFacts | "mail_provider" | "unknown";
}>;

/** What a lease may do with a target: act on it, or the code it refuses with. */
export const LEASE_ALLOWED = "allowed" as const;

export type LeaseAccountVerdict =
  | typeof LEASE_ALLOWED
  | "staff_lease_account_not_recent"
  | "staff_lease_account_suspended_before"
  | "staff_lease_account_shared"
  | "staff_lease_account_paying"
  | "staff_lease_account_domain_in_use";

function olderThanLeaseAge({ createdAt, at }: { createdAt: Instant; at: Instant }): boolean {
  const ageMs = at.epochMilliseconds - createdAt.epochMilliseconds;
  return ageMs > STAFF_ACCESS_LEASE_LIMITS.accountAgeHours * HOUR_MS;
}

/** The account guard without its domain step: what a domain's other accounts are judged by. */
export function accountOwnVerdict({
  facts,
  at,
}: {
  facts: Omit<LeaseAccountFacts, "emailDomain">;
  at: Instant;
}): LeaseAccountVerdict {
  if (facts.createdAt === null || olderThanLeaseAge({ createdAt: facts.createdAt, at })) {
    return "staff_lease_account_not_recent";
  }
  if (facts.suspension !== "none") return "staff_lease_account_suspended_before";
  const organizations = facts.organizations;
  const shared =
    organizations === null ||
    facts.invitedElsewhere !== false ||
    organizations.some(
      ({ otherMembers, pendingInvites }) => otherMembers !== 0 || pendingInvites !== 0,
    );
  if (shared) return "staff_lease_account_shared";
  const paying = organizations.some(
    ({ subscriptions, planFree }) => subscriptions !== 0 || planFree !== true,
  );
  return paying ? "staff_lease_account_paying" : LEASE_ALLOWED;
}

/**
 * How a domain's other account counts against a ban: the account guard's own steps, where one
 * already suspended counts as unused (a lease suspends a domain's accounts, then bans it) and one
 * a person lifted still blocks.
 */
export function domainPeerVerdict({
  facts,
  at,
}: {
  facts: Omit<LeaseAccountFacts, "emailDomain">;
  at: Instant;
}): LeaseAccountVerdict {
  const suspension = facts.suspension === "open" ? "none" : facts.suspension;
  return accountOwnVerdict({ facts: { ...facts, suspension }, at });
}

/**
 * The widest domain a lease's domain guard reads for `domain`: its parents while a ban could still
 * name them, so `eu.acme.example` is judged with every account on `acme.example`.
 */
export function guardedDomainOf({
  domain,
  bannable,
}: {
  domain: string;
  bannable: (candidate: string) => boolean;
}): string {
  const labels = domain.split(".");
  let widest = domain;
  for (let from = 1; from < labels.length; from++) {
    const parent = labels.slice(from).join(".");
    if (!bannable(parent)) break;
    widest = parent;
  }
  return widest;
}

/** Whether a lease may suspend this account, or the code it refuses with. */
export function accountLeaseVerdict({
  facts,
  at,
}: {
  facts: LeaseAccountFacts;
  at: Instant;
}): LeaseAccountVerdict {
  const own = accountOwnVerdict({ facts, at });
  if (own !== LEASE_ALLOWED) return own;
  if (facts.emailDomain === "mail_provider") return LEASE_ALLOWED;
  if (facts.emailDomain === "unknown") return "staff_lease_account_domain_in_use";
  return domainLeaseVerdict({ ...facts.emailDomain, at }) === LEASE_ALLOWED
    ? LEASE_ALLOWED
    : "staff_lease_account_domain_in_use";
}

/** Whether a lease may ban a domain these accounts use, or the code it refuses with. */
export function domainLeaseVerdict({
  accounts,
  more,
  at,
}: LeaseDomainFacts & { at: Instant }):
  | typeof LEASE_ALLOWED
  | "staff_lease_domain_established"
  | "staff_lease_domain_in_use" {
  if (more || accounts.some(({ createdAt }) => olderThanLeaseAge({ createdAt, at }))) {
    return "staff_lease_domain_established";
  }
  return accounts.some(({ verdict }) => verdict !== LEASE_ALLOWED)
    ? "staff_lease_domain_in_use"
    : LEASE_ALLOWED;
}

/** How many targets of a kind a lease may name in a rolling hour. */
export function leaseCapOf({ kind }: { kind: "accounts" | "domains" }): number {
  return kind === "accounts"
    ? STAFF_ACCESS_LEASE_LIMITS.accountsPerHour
    : STAFF_ACCESS_LEASE_LIMITS.domainsPerHour;
}

/** The start of the rolling hour a cap counts. */
export function leaseWindowStart({ at }: { at: Instant }): Instant {
  return at.subtract({ milliseconds: HOUR_MS });
}

/** The moment `hours` before `at`. */
export function hoursBefore({ at, hours }: { at: Instant; hours: number }): Instant {
  return Temporal.Instant.fromEpochMilliseconds(at.epochMilliseconds - hours * HOUR_MS);
}

/** A target a lease left alone: the code and its customer-safe message. */
export type Refused = { code: string; message: string };

/** A handled refusal as a target's answer. */
export function refusalOf(error: HandledError): Refused {
  return { code: error.code, message: error.message };
}
