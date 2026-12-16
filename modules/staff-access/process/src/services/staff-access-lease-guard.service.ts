/**
 * What a lease's guard reads before each target (ADR-219, decision 4): every fact the pure
 * verdicts judge, a failed read becoming the refusal.
 * Spec: modules/staff-access/specs/staff-access-lease.feature
 */
import type { AccountSuspensionApi } from "@langwatch/account-suspension-contract";
import type { BillingApi } from "@langwatch/enterprise-billing-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { HandledError } from "@langwatch/handled-error";
import { createLogger } from "@langwatch/observability";
import {
  BannedEmailDomainMailProviderError,
  normaliseBannedDomain,
  type OrganizationApi,
} from "@langwatch/organization-contract";
import {
  STAFF_ACCESS_LEASE_LIMITS,
  StaffLeaseAccountDomainInUseError,
  StaffLeaseAccountNotRecentError,
  StaffLeaseAccountPayingError,
  StaffLeaseAccountSharedError,
  StaffLeaseAccountSuspendedBeforeError,
  StaffLeaseDomainEstablishedError,
  StaffLeaseDomainInUseError,
} from "@langwatch/staff-access-contract";
import { fromDate, type Instant } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";

import type { StaffAccessRequestRow } from "../repositories/staff-access.repository.ts";
import {
  accountLeaseVerdict,
  domainLeaseVerdict,
  domainPeerVerdict,
  guardedDomainOf,
  LEASE_ALLOWED,
  type LeaseAccountFacts,
  type LeaseDomainFacts,
  type LeaseOrganizationFacts,
  type Refused,
  refusalOf,
} from "../rules/staff-access-lease.rules.ts";

const logger = createLogger("langwatch:staff-access:lease-guard");

const OPEN_INVITES = new Set(["PENDING", "WAITING_APPROVAL", "PAYMENT_PENDING"]);

const LEASE_REFUSALS: Record<string, () => HandledError> = {
  staff_lease_account_not_recent: () => new StaffLeaseAccountNotRecentError(),
  staff_lease_account_suspended_before: () => new StaffLeaseAccountSuspendedBeforeError(),
  staff_lease_account_shared: () => new StaffLeaseAccountSharedError(),
  staff_lease_account_paying: () => new StaffLeaseAccountPayingError(),
  staff_lease_account_domain_in_use: () => new StaffLeaseAccountDomainInUseError(),
  staff_lease_domain_established: () => new StaffLeaseDomainEstablishedError(),
  staff_lease_domain_in_use: () => new StaffLeaseDomainInUseError(),
};

export type LeaseGuardDeps = Readonly<{
  users: Pick<UserApi, "findById" | "findAccountsOnDomain">;
  organizations: Pick<
    OrganizationApi,
    "listMembers" | "findInviteFacts" | "findPendingInvitesForEmail"
  >;
  accountSuspensions: Pick<AccountSuspensionApi, "previewSuspension" | "findSuspensionBases">;
  billing: Pick<BillingApi, "getOrganizationBillingFacts">;
  entitlements: Pick<EntitlementApi, "getActivePlan">;
  now: () => Instant;
}>;

/** What the guard read about one account, and the organizations `signups.recent` shows. */
type AccountRead = Readonly<{
  verdict: string;
  organizations: { organizationId: string; name: string; otherMembers: number | null }[];
  /** The suspension basis read, which the write signs so a lift after the read refuses it. */
  basis?: { userId: string; basis: string; liftUnfinished: boolean };
}>;

/** One call's domain reads, so `signups.recent` reads each domain once. */
export type DomainMemo = Map<string, Promise<DomainRead>>;

/** The accounts on a domain, each named, before the account being judged is left out. */
type DomainRead =
  | Readonly<{
      accounts: readonly { userId: string; createdAt: Instant; verdict: string }[];
      more: boolean;
    }>
  | "unknown";

export class StaffAccessLeaseGuardService {
  private constructor(private readonly deps: LeaseGuardDeps) {}

  static create(deps: LeaseGuardDeps): StaffAccessLeaseGuardService {
    return new StaffAccessLeaseGuardService(deps);
  }

  /** The code and customer-safe message a guard's verdict answers with. */
  refusedWith(code: string): Refused {
    const known = LEASE_REFUSALS[code];
    return known ? refusalOf(known()) : { code, message: "This account cannot be suspended." };
  }

  /** The domain as the ban stores it, or why a lease leaves it alone. */
  async checkDomain({
    row,
    raw,
  }: {
    row: StaffAccessRequestRow;
    raw: string;
  }): Promise<{ domain: string } | { refused: Refused }> {
    let domain: string;
    try {
      domain = normaliseBannedDomain({ raw });
    } catch (error) {
      if (HandledError.isHandled(error)) return { refused: refusalOf(error) };
      throw error;
    }
    const facts = await this.domainFacts({ row, domain, excluding: null, memo: new Map() });
    const verdict =
      facts === "unknown"
        ? "staff_lease_domain_in_use"
        : domainLeaseVerdict({ ...facts, at: this.deps.now() });
    return verdict === LEASE_ALLOWED ? { domain } : { refused: this.refusedWith(verdict) };
  }

  /** The accounts on a domain, its parents a ban could name and their subdomains, each judged. */
  private async domainFacts({
    row,
    domain,
    excluding,
    memo,
  }: {
    row: StaffAccessRequestRow | null;
    domain: string;
    excluding: string | null;
    memo: DomainMemo;
  }): Promise<LeaseDomainFacts | "unknown"> {
    const guarded = guardedDomainOf({ domain, bannable: isBannable });
    const known = memo.get(guarded) ?? this.readDomain({ row, domain: guarded });
    memo.set(guarded, known);
    const facts = await known;
    if (facts === "unknown") return facts;
    const max = STAFF_ACCESS_LEASE_LIMITS.domainAccountsMax;
    const accounts = facts.accounts.filter(({ userId }) => userId !== excluding);
    return { accounts: accounts.slice(0, max), more: facts.more || accounts.length > max };
  }

  private async readDomain({
    row,
    domain,
  }: {
    row: StaffAccessRequestRow | null;
    domain: string;
  }): Promise<DomainRead> {
    const max = STAFF_ACCESS_LEASE_LIMITS.domainAccountsMax;
    try {
      const found = await this.deps.users.findAccountsOnDomain({ domain, limit: max + 2 });
      const accounts = await Promise.all(
        found.slice(0, max + 1).map(async (account) => ({
          userId: account.id,
          createdAt: fromDate(account.createdAt),
          verdict: (await this.readAccount({ row, userId: account.id, withDomain: false })).verdict,
        })),
      );
      return { accounts, more: found.length > max + 1 };
    } catch (error) {
      logger.warn({ error, domain }, "a lease could not read the accounts on a domain");
      return "unknown";
    }
  }

  /** Every fact the account guard reads; a read that fails is null, which the guard refuses. */
  async readAccount({
    row,
    userId,
    withDomain,
    at = this.deps.now(),
    memo = new Map(),
  }: {
    row: StaffAccessRequestRow | null;
    userId: string;
    withDomain: boolean;
    at?: Instant;
    memo?: DomainMemo;
  }): Promise<AccountRead> {
    const user = await this.deps.users.findById({ id: userId }).catch(() => null);
    if (!user) return { verdict: "staff_lease_account_not_recent", organizations: [] };
    const preview = await this.deps.accountSuspensions
      .previewSuspension({
        actor: { type: "user", ...(row ? { id: row.ownerUserId } : {}) },
        userIds: [userId],
      })
      .catch(() => null);
    const account = preview?.accounts[0];
    if (account?.outcome === "refused") return { verdict: account.code, organizations: [] };
    const named =
      account?.outcome === "previewed"
        ? [...account.preview.ownOrganizations, ...account.preview.sharedOrganizations]
        : null;
    const organizations = named
      ? await Promise.all(
          named.map(({ organizationId }) => this.organizationFacts({ organizationId })),
        )
      : null;
    const [basis] = await this.deps.accountSuspensions
      .findSuspensionBases({ userIds: [userId] })
      .catch(() => [undefined]);
    const facts: LeaseAccountFacts = {
      createdAt: fromDate(user.createdAt),
      suspension: basis === undefined ? "lifted" : basis.suspension,
      organizations,
      invitedElsewhere: user.email ? await this.invitedElsewhere({ email: user.email }) : false,
      emailDomain:
        withDomain && user.email
          ? await this.emailDomainFacts({ row, email: user.email, userId, memo })
          : "mail_provider",
    };
    const verdict = withDomain
      ? accountLeaseVerdict({ facts, at })
      : domainPeerVerdict({ facts, at });
    return {
      verdict,
      ...(basis
        ? { basis: { userId, basis: basis.basis, liftUnfinished: basis.liftUnfinished } }
        : {}),
      organizations: (named ?? []).map(({ organizationId, organizationName }, index) => ({
        organizationId,
        name: organizationName,
        otherMembers: organizations?.[index]?.otherMembers ?? null,
      })),
    };
  }

  private async organizationFacts({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<LeaseOrganizationFacts> {
    const [members, invites, billing, plan] = await Promise.all([
      this.deps.organizations
        .listMembers({ organizationId, includeDisabled: true, limit: 1 })
        .then(({ totalCount }) => Math.max(0, totalCount - 1))
        .catch(unread({ read: "members", organizationId })),
      this.deps.organizations
        .findInviteFacts({ organizationId })
        .then((facts) => facts.filter(({ status }) => OPEN_INVITES.has(status)).length)
        .catch(unread({ read: "invites", organizationId })),
      this.deps.billing
        .getOrganizationBillingFacts({ organizationId })
        .then(
          (facts) =>
            facts.subscriptionsByState.reduce((sum, { count }) => sum + count, 0) +
            (facts.current === null ? 0 : 1),
        )
        .catch(unread({ read: "billing", organizationId })),
      this.deps.entitlements
        .getActivePlan({ organizationId })
        .then(({ free }) => free)
        .catch(unread({ read: "plan", organizationId })),
    ]);
    return {
      organizationId,
      otherMembers: members,
      pendingInvites: invites,
      subscriptions: billing,
      planFree: plan,
    };
  }

  private async invitedElsewhere({ email }: { email: string }): Promise<boolean | null> {
    return this.deps.organizations
      .findPendingInvitesForEmail({ email })
      .then((invites) => invites.length > 0)
      .catch(() => null);
  }

  private async emailDomainFacts({
    row,
    email,
    userId,
    memo,
  }: {
    row: StaffAccessRequestRow | null;
    email: string;
    userId: string;
    memo: DomainMemo;
  }): Promise<LeaseAccountFacts["emailDomain"]> {
    const raw = email.slice(email.lastIndexOf("@") + 1);
    let domain: string;
    try {
      domain = normaliseBannedDomain({ raw });
    } catch (error) {
      return error instanceof BannedEmailDomainMailProviderError ? "mail_provider" : "unknown";
    }
    return this.domainFacts({ row, domain, excluding: userId, memo });
  }
}

function isBannable(domain: string): boolean {
  try {
    normaliseBannedDomain({ raw: domain });
    return true;
  } catch {
    return false;
  }
}

/** A guard read that failed: logged, then null, which the guard refuses (fails closed). */
function unread({ read, organizationId }: { read: string; organizationId: string }) {
  return (error: unknown): null => {
    logger.warn(
      { error, read, organizationId },
      "a lease guard read failed; the target is refused",
    );
    return null;
  };
}
