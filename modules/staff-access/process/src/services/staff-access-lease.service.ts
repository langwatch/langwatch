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
import type { BannedEmailDomain, OrganizationApi } from "@langwatch/organization-contract";
import {
  STAFF_ACCESS_LEASE_LIMITS,
  StaffLeaseBatchTooLargeError,
  StaffLeaseCapReachedError,
  type StaffAccessBanDomainAnswer,
  type StaffAccessDoorSession,
  type StaffAccessFunctionInput,
  type StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import type { Instant } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";

import type {
  StaffAccessEventRepository,
  StaffAccessEventRow,
  StaffAccessRequestRepository,
  StaffAccessRequestRow,
} from "../repositories/staff-access.repository.ts";
import { isoOfMs, pageInputOf, pageOf } from "../rules/staff-access-function.rules.ts";
import {
  LEASE_ALLOWED,
  hoursBefore,
  leaseCapOf,
  leaseWindowStart,
  type Refused,
  refusalOf,
} from "../rules/staff-access-lease.rules.ts";
import { hasPassed } from "../rules/staff-access.rules.ts";
import {
  type DomainMemo,
  StaffAccessLeaseGuardService,
} from "./staff-access-lease-guard.service.ts";
import type { StaffAccessRefusalTrailService } from "./staff-access-refusal-trail.service.ts";
import type { StaffAccessRequesterService } from "./staff-access-requester.service.ts";

const logger = createLogger("langwatch:staff-access:lease");

const SUSPEND = {
  operation: "staffAccess.suspendAccount",
  path: "/api/staff-access/ops/suspensions",
  permission: "opsSuspend:create",
  /** The trail row names the call's targets under this key, refused ones included. */
  targetsKey: "userIds",
} as const;
const BAN = {
  operation: "staffAccess.banEmailDomains",
  path: "/api/staff-access/ops/banned-email-domains",
  permission: "opsBanDomain:create",
  targetsKey: "domains",
} as const;

const RECENT_SIGNUPS_READ = 500;
/** Organizations shown per account in `signups.recent`; the page total counts the rest. */
const ORGANIZATIONS_SHOWN = 10;
const DEFAULT_SINCE_HOURS = 24;
const NEWEST_FIRST_BASE = 10 ** 15;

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

export class StaffAccessLeaseService {
  private readonly guard: StaffAccessLeaseGuardService;

  private constructor(private readonly deps: LeaseDeps) {
    this.guard = StaffAccessLeaseGuardService.create(deps);
  }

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
          outcomes.push(
            ...(await this.suspendOne({ row, userId, requesterName: requester?.name })),
          );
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
          const outcome = await this.banOne({ row, raw });
          if ("code" in outcome) answer.refused.push({ domain: raw, ...outcome });
          else if (outcome.banned) answer.banned.push(outcome.banned);
          else answer.alreadyBanned.push(outcome.domain);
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
      const read = await this.guard.readAccount({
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
        organizations: {
          items: read.organizations.slice(0, ORGANIZATIONS_SHOWN),
          total: read.organizations.length,
          truncated: read.organizations.length > ORGANIZATIONS_SHOWN,
          nextCursor: null,
        },
        leaseRefusal: read.verdict === LEASE_ALLOWED ? null : read.verdict,
      });
    }
    const capped = accounts.length >= RECENT_SIGNUPS_READ;
    return { ...page, items, truncated: page.truncated || capped };
  }

  /**
   * One target: the guard, then the lease read again, then the write signed with the basis the
   * guard read. A write that fails is that target's answer, never the call's (ADR-219, decision 4).
   */
  private async suspendOne({
    row,
    userId,
    requesterName,
  }: {
    row: StaffAccessRequestRow;
    userId: string;
    requesterName: string | undefined;
  }): Promise<AccountSuspensionBatchResult["outcomes"]> {
    const read = await this.guard.readAccount({ row, userId, withDomain: true });
    if (read.verdict !== LEASE_ALLOWED) {
      return [{ userId, outcome: "refused", ...this.guard.refusedWith(read.verdict) }];
    }
    const state = await this.leaseState({ id: row.id });
    if (state !== "live") return [{ userId, outcome: "refused", ...state }];
    try {
      const result = await this.deps.accountSuspensions.suspend({
        userIds: [userId],
        reason: row.reason,
        signedBases: read.basis ? [read.basis] : [],
        actor: {
          kind: "agent",
          operatorUserId: row.ownerUserId,
          requesterId: row.requesterId,
          requesterName: requesterName ?? "",
          requestId: row.id,
        },
      });
      return result.outcomes;
    } catch (error) {
      return [{ userId, outcome: "refused", ...targetFailure({ error, target: userId }) }];
    }
  }

  /** One domain: the guard, then the lease read again, then the ban; a failed ban is its answer. */
  private async banOne({
    row,
    raw,
  }: {
    row: StaffAccessRequestRow;
    raw: string;
  }): Promise<Refused | { domain: string; banned: BannedEmailDomain | null }> {
    const checked = await this.guard.checkDomain({ row, raw });
    if ("refused" in checked) return checked.refused;
    const state = await this.leaseState({ id: row.id });
    if (state !== "live") return state;
    return this.deps.organizations
      .banEmailDomains({
        domains: [checked.domain],
        reason: row.reason,
        by: { kind: "agent", operatorUserId: row.ownerUserId, requestId: row.id },
        onListed: "skip",
      })
      .then(([banned]) => ({ domain: checked.domain, banned: banned ?? null }))
      .catch((error: unknown) => targetFailure({ error, target: raw }));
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
      functionInput: JSON.stringify({ [call.targetsKey]: targets }),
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
      return refusalOf(new StaffAccessRevokedError());
    }
    if (
      row.accessExpiresAt === null ||
      hasPassed({ moment: row.accessExpiresAt, at: this.deps.now() })
    ) {
      return refusalOf(new StaffAccessExpiredError());
    }
    return "live";
  }
}

/** A target's write that failed: a handled refusal answers as itself, anything else is logged. */
function targetFailure({ error, target }: { error: unknown; target: string }): Refused {
  if (HandledError.isHandled(error) && error.httpStatus < 500) return refusalOf(error);
  logger.error({ error, target }, "a staff access lease write failed for one target");
  return {
    code: "staff_lease_target_failed",
    message: "This target's outcome is unknown; check its state before trying it again.",
  };
}
