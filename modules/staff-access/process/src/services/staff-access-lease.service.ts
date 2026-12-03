/**
 * A time-boxed lease (ADR-219): one approval, then suspensions of new, unpaid, sole-member
 * accounts and bans of unused sign-up domains within hourly caps, each target guarded right
 * before its own write. Spec: modules/staff-access/specs/staff-access-lease.feature
 */
import type {
  AccountSuspensionApi,
  AccountSuspensionBatchResult,
} from "@langwatch/account-suspension-contract";
import {
  StaffAccessAuditUnavailableError,
  StaffAccessExpiredError,
  StaffAccessRevokedError,
} from "@langwatch/api";
import type { BillingApi } from "@langwatch/enterprise-billing-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { HandledError } from "@langwatch/handled-error";
import { generate } from "@langwatch/ksuid";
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
  StaffLeaseBatchTooLargeError,
  StaffLeaseCapReachedError,
  StaffLeaseDomainEstablishedError,
  StaffLeaseDomainInUseError,
  type StaffAccessBanDomainAnswer,
  type StaffAccessDoorSession,
  type StaffAccessFunctionInput,
  type StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import { fromDate, type Instant } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";

import type {
  StaffAccessEventRepository,
  StaffAccessEventRow,
  StaffAccessRequestRepository,
  StaffAccessRequestRow,
} from "../repositories/staff-access.repository.ts";
import { isoOfMs, pageInputOf, pageOf } from "../rules/staff-access-function.rules.ts";
import {
  accountLeaseVerdict,
  domainLeaseVerdict,
  domainPeerVerdict,
  guardedDomainOf,
  LEASE_ALLOWED,
  hoursBefore,
  leaseCapOf,
  leaseWindowStart,
  type LeaseAccountFacts,
  type LeaseDomainFacts,
  type LeaseOrganizationFacts,
} from "../rules/staff-access-lease.rules.ts";
import { hasPassed } from "../rules/staff-access.rules.ts";
import type { StaffAccessRefusalTrailService } from "./staff-access-refusal-trail.service.ts";
import type { StaffAccessRequesterService } from "./staff-access-requester.service.ts";

const logger = createLogger("langwatch:staff-access:lease");

const SUSPEND = {
  operation: "staffAccess.suspendAccount",
  path: "/api/staff-access/ops/suspensions",
  permission: "opsSuspend:create",
} as const;
const BAN = {
  operation: "staffAccess.banEmailDomains",
  path: "/api/staff-access/ops/banned-email-domains",
  permission: "opsBanDomain:create",
} as const;

const OPEN_INVITES = new Set(["PENDING", "WAITING_APPROVAL", "PAYMENT_PENDING"]);
const RECENT_SIGNUPS_READ = 500;
const DEFAULT_SINCE_HOURS = 24;
const NEWEST_FIRST_BASE = 10 ** 15;

const REFUSALS: Record<string, () => HandledError> = {
  staff_lease_account_not_recent: () => new StaffLeaseAccountNotRecentError(),
  staff_lease_account_suspended_before: () => new StaffLeaseAccountSuspendedBeforeError(),
  staff_lease_account_shared: () => new StaffLeaseAccountSharedError(),
  staff_lease_account_paying: () => new StaffLeaseAccountPayingError(),
  staff_lease_account_domain_in_use: () => new StaffLeaseAccountDomainInUseError(),
  staff_lease_domain_established: () => new StaffLeaseDomainEstablishedError(),
  staff_lease_domain_in_use: () => new StaffLeaseDomainInUseError(),
};

type LeaseDeps = Readonly<{
  requests: Pick<StaffAccessRequestRepository, "findById">;
  events: Pick<StaffAccessEventRepository, "createWithinCap" | "finish">;
  requesters: Pick<StaffAccessRequesterService, "findByIds">;
  users: Pick<UserApi, "findById" | "findAccountsOnDomain" | "findCreatedSince">;
  organizations: Pick<
    OrganizationApi,
    "listMembers" | "findInviteFacts" | "findPendingInvitesForEmail" | "banEmailDomains"
  >;
  accountSuspensions: Pick<
    AccountSuspensionApi,
    "suspend" | "previewSuspension" | "findSuspensionBases"
  >;
  billing: Pick<BillingApi, "getOrganizationBillingFacts">;
  entitlements: Pick<EntitlementApi, "getActivePlan">;
  refusals: Pick<StaffAccessRefusalTrailService, "markWritten">;
  now: () => Instant;
}>;

/** What the guard read about one account, and the organizations `signups.recent` shows. */
type AccountRead = Readonly<{
  verdict: string;
  organizations: { organizationId: string; name: string; otherMembers: number }[];
}>;

type Refused = { code: string; message: string };

/** One call's domain reads, so `signups.recent` reads each domain once. */
type DomainMemo = Map<string, Promise<DomainRead>>;

/** The accounts on a domain, each named, before the account being judged is left out. */
type DomainRead =
  | Readonly<{
      accounts: readonly { userId: string; createdAt: Instant; verdict: string }[];
      more: boolean;
    }>
  | "unknown";

export class StaffAccessLeaseService {
  private constructor(private readonly deps: LeaseDeps) {}

  static create(deps: LeaseDeps): StaffAccessLeaseService {
    return new StaffAccessLeaseService(deps);
  }

  /**
   * @throws {StaffLeaseBatchTooLargeError} past 10 accounts in one call
   * @throws {StaffAccessRevokedError} or {StaffAccessExpiredError} once the lease ended
   * @throws {StaffLeaseCapReachedError} past 30 accounts named in the last hour
   */
  async suspendAccounts({
    session,
    row,
    userIds,
  }: {
    session: Extract<StaffAccessDoorSession, { kind: "ops" }>;
    row: StaffAccessRequestRow;
    userIds: readonly string[];
  }): Promise<AccountSuspensionBatchResult> {
    const targets = [...new Set(userIds)];
    const [requester] = await this.deps.requesters.findByIds({ ids: [row.requesterId] });
    return this.inCall({
      session,
      row,
      call: SUSPEND,
      targets,
      cap: leaseCapOf({ kind: "accounts" }),
      run: async () => {
        const outcomes: AccountSuspensionBatchResult["outcomes"] = [];
        for (const userId of targets) {
          const state = await this.leaseState({ id: row.id });
          if (state !== "live") {
            outcomes.push({ userId, outcome: "refused", ...state });
            continue;
          }
          const { verdict } = await this.readAccount({ row, userId, withDomain: true });
          if (verdict !== LEASE_ALLOWED) {
            outcomes.push({ userId, outcome: "refused", ...refusedWith(verdict) });
            continue;
          }
          const result = await this.deps.accountSuspensions.suspend({
            userIds: [userId],
            reason: row.reason,
            actor: {
              kind: "agent",
              operatorUserId: row.ownerUserId,
              requesterId: row.requesterId,
              requesterName: requester?.name ?? "",
              requestId: row.id,
            },
          });
          outcomes.push(...result.outcomes);
        }
        return { outcomes };
      },
    });
  }

  /**
   * @throws {StaffLeaseBatchTooLargeError} past 10 domains in one call
   * @throws {StaffAccessRevokedError} or {StaffAccessExpiredError} once the lease ended
   * @throws {StaffLeaseCapReachedError} past 12 domains named in the last hour
   */
  async banDomains({
    session,
    row,
    domains,
  }: {
    session: Extract<StaffAccessDoorSession, { kind: "ops" }>;
    row: StaffAccessRequestRow;
    domains: readonly string[];
  }): Promise<StaffAccessBanDomainAnswer> {
    const targets = [...new Set(domains.map((domain) => domain.trim().toLowerCase()))];
    return this.inCall({
      session,
      row,
      call: BAN,
      targets,
      cap: leaseCapOf({ kind: "domains" }),
      run: async () => {
        const answer: StaffAccessBanDomainAnswer = { banned: [], alreadyBanned: [], refused: [] };
        for (const raw of targets) {
          const state = await this.leaseState({ id: row.id });
          const checked =
            state === "live" ? await this.checkDomain({ row, raw }) : { refused: state };
          if ("refused" in checked) {
            answer.refused.push({ domain: raw, ...checked.refused });
            continue;
          }
          const banned = await this.deps.organizations
            .banEmailDomains({
              domains: [checked.domain],
              reason: row.reason,
              by: { kind: "agent", operatorUserId: row.ownerUserId, requestId: row.id },
              onListed: "skip",
            })
            .then(([first]) => first ?? null)
            .catch((error: unknown) => refusalOrThrow(error));
          if (banned !== null && "code" in banned) answer.refused.push({ domain: raw, ...banned });
          else if (banned) answer.banned.push(banned);
          else answer.alreadyBanned.push(checked.domain);
        }
        return answer;
      },
    });
  }

  /** `signups.recent`: the last hours' accounts, newest first, each with the guard's answer. */
  async recentSignups({
    input,
    at,
  }: {
    input: StaffAccessFunctionInput<"signups.recent">;
    at: Instant;
  }): Promise<StaffAccessFunctionOutput<"signups.recent">> {
    const since = hoursBefore({ at, hours: input.sinceHours ?? DEFAULT_SINCE_HOURS });
    const accounts = await this.deps.users.findCreatedSince({
      since: since.epochMilliseconds,
      limit: RECENT_SIGNUPS_READ,
    });
    const page = pageOf({
      rows: accounts,
      keyOf: (account) =>
        `${String(NEWEST_FIRST_BASE - account.createdAt.getTime()).padStart(16, "0")}:${account.id}`,
      name: "signups.recent",
      ...pageInputOf(input),
    });
    const items = [];
    const memo: DomainMemo = new Map();
    for (const account of page.items) {
      const read = await this.readAccount({
        row: null,
        userId: account.id,
        withDomain: true,
        at,
        memo,
      });
      items.push({
        userId: account.id,
        email: account.email,
        createdAt: isoOfMs(account.createdAt.getTime()),
        deactivated: account.deactivatedAt !== null,
        organizations: read.organizations,
        leaseRefusal: read.verdict === LEASE_ALLOWED ? null : read.verdict,
      });
    }
    return { ...page, items };
  }

  /** The trail row within the cap, then the run; the row is finished with the call's answer. */
  private async inCall<Answer>({
    session,
    row,
    call,
    targets,
    cap,
    run,
  }: {
    session: Extract<StaffAccessDoorSession, { kind: "ops" }>;
    row: StaffAccessRequestRow;
    call: typeof SUSPEND | typeof BAN;
    targets: readonly string[];
    cap: number;
    run: () => Promise<Answer>;
  }): Promise<Answer> {
    if (targets.length > STAFF_ACCESS_LEASE_LIMITS.targetsPerCall) {
      throw new StaffLeaseBatchTooLargeError();
    }
    const state = await this.leaseState({ id: row.id });
    if (state !== "live" && state.code === "staff_access_expired") {
      throw new StaffAccessExpiredError();
    }
    if (state !== "live") throw new StaffAccessRevokedError();
    const at = this.deps.now();
    const event: StaffAccessEventRow = {
      id: generate("staffevent").toString(),
      requestId: row.id,
      at,
      method: "POST",
      path: call.path,
      operation: call.operation,
      functionName: null,
      functionInput: null,
      rowCount: targets.length,
      permissions: [call.permission],
      organizationId: null,
      projectId: null,
      status: null,
      errorCode: null,
      durationMs: null,
      ipAddress: session.ipAddress,
      userAgent: session.userAgent,
    };
    let admitted: boolean;
    try {
      admitted = await this.deps.events.createWithinCap({
        row: event,
        since: leaseWindowStart({ at }),
        cap,
      });
    } catch (error) {
      logger.error({ error, approval: row.id }, "a staff access lease trail row was not written");
      throw new StaffAccessAuditUnavailableError();
    }
    if (!admitted) throw new StaffLeaseCapReachedError({ retryAfterMs: 60 * 60 * 1000 });
    const finish = (status: number, errorCode: string | null) =>
      this.deps.events
        .finish({
          id: event.id,
          status,
          errorCode,
          durationMs: this.deps.now().epochMilliseconds - at.epochMilliseconds,
        })
        .catch(() => undefined);
    try {
      const answer = await run();
      await finish(200, null);
      return answer;
    } catch (error) {
      const handled = HandledError.isHandled(error) ? error : null;
      await finish(handled?.httpStatus ?? 500, handled?.code ?? null);
      this.deps.refusals.markWritten(error);
      throw error;
    }
  }

  /** Why the lease can no longer act, read afresh: a revoke or its end stops the rest of a call. */
  private async leaseState({ id }: { id: string }): Promise<"live" | Refused> {
    const [row] = await this.deps.requests.findById({ id });
    if (!row || row.revokedAt !== null || row.status !== "redeemed") {
      return handledOf(new StaffAccessRevokedError());
    }
    if (
      row.accessExpiresAt === null ||
      hasPassed({ moment: row.accessExpiresAt, at: this.deps.now() })
    ) {
      return handledOf(new StaffAccessExpiredError());
    }
    return "live";
  }

  /** The domain as the ban stores it, or why a lease leaves it alone. */
  private async checkDomain({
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
      if (HandledError.isHandled(error)) return { refused: handledOf(error) };
      throw error;
    }
    const facts = await this.domainFacts({ row, domain, excluding: null, memo: new Map() });
    const verdict =
      facts === "unknown"
        ? "staff_lease_domain_in_use"
        : domainLeaseVerdict({ ...facts, at: this.deps.now() });
    return verdict === LEASE_ALLOWED ? { domain } : { refused: refusedWith(verdict) };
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
  private async readAccount({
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
      organizations: (named ?? []).map(({ organizationId, organizationName }, index) => ({
        organizationId,
        name: organizationName,
        otherMembers: organizations?.[index]?.otherMembers ?? 0,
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

/** A refusal the ban answered for one domain, so the call reports it and goes on; else throws. */
function refusalOrThrow(error: unknown): Refused {
  if (HandledError.isHandled(error) && error.httpStatus < 500) return handledOf(error);
  throw error;
}

function handledOf(error: HandledError): Refused {
  return { code: error.code, message: error.message };
}

/** The code and customer-safe message a guard's refusal answers with. */
function refusedWith(code: string): Refused {
  const known = REFUSALS[code];
  return known ? handledOf(known()) : { code, message: "This account cannot be suspended." };
}
