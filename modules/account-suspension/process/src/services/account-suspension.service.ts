/**
 * The one operation that suspends an abusive account, and its undo (ADR-209). Every change is
 * an owner's `*Api` call; this service decides the order, the scope and what it records.
 * Spec: modules/account-suspension/specs/account-suspension.feature
 */
import {
  ACCOUNT_SUSPENSION_FAILED_ALERT,
  AccountSuspensionDecisionChangedError,
  AccountSuspensionLiftUnfinishedError,
  AccountSuspensionOperatorRefusedError,
  AccountSuspensionSelfRefusedError,
  AccountSuspensionUserNotFoundError,
  type AccountSuspensionActor,
  type AccountSuspensionBatchResult,
  type AccountSuspensionPreview,
  type AccountSuspensionPreviewList,
  type AccountSuspensionResult,
  type AccountUnsuspensionResult,
  type PaidSeatOrganization,
} from "@langwatch/account-suspension-contract";
import type { UserProfile } from "@langwatch/user-contract";

import type { AccountSuspensionRow } from "../repositories/account-suspension.repository.ts";
import {
  NO_SUSPENSION_BASIS,
  refusalOf,
  SIGN_UP_SCREENING_SUSPENSION_REASON,
  suspensionBasisOf,
  UNEXPECTED_CODE,
  viewOf,
  ZERO_COUNTS,
} from "../rules/account-suspension.rules.ts";
import { AccountSuspensionLiftService } from "./account-suspension-lift.service.ts";
import {
  AccountSuspensionRunService,
  type AccountSuspensionDeps,
} from "./account-suspension-run.service.ts";
import { AccountSuspensionStandingService } from "./account-suspension-standing.service.ts";

/** A run that ended (or began) this long ago, still `suspending`, is the sweep's to finish. */
export const ACCOUNT_SUSPENSION_QUIET_MS = 2 * 60 * 1000;
/** How many stuck suspensions one sweep reruns. */
const SWEEP_BATCH = 20;

/** Refusals a later delivery may pass: an unexpected failure, or a lift still restoring. */
const RETRIED_REFUSALS: ReadonlySet<string> = new Set([
  UNEXPECTED_CODE,
  "account_suspension_lift_unfinished",
]);

/** Whether this suspension was the one the screening asked for. */
function suspendedFor({
  row,
  screeningId,
}: {
  row: AccountSuspensionRow;
  screeningId: string;
}): boolean {
  return row.actor.kind === "screening" && row.actor.screeningId === screeningId;
}

export class AccountSuspensionService {
  private readonly standing: AccountSuspensionStandingService;
  private readonly runs: AccountSuspensionRunService;
  private readonly lifts: AccountSuspensionLiftService;

  private constructor(private readonly deps: AccountSuspensionDeps) {
    this.standing = AccountSuspensionStandingService.create(deps);
    this.runs = AccountSuspensionRunService.create(deps);
    this.lifts = AccountSuspensionLiftService.create(deps);
  }

  static create(deps: AccountSuspensionDeps): AccountSuspensionService {
    return new AccountSuspensionService(deps);
  }

  /** What suspending each person would change, or the refusal a suspend would answer. */
  async preview({
    userIds,
    operatorUserId,
  }: {
    userIds: readonly string[];
    operatorUserId: string;
  }): Promise<AccountSuspensionPreviewList> {
    const accounts: AccountSuspensionPreviewList["accounts"] = [];
    for (const userId of new Set(userIds)) {
      try {
        const preview = await this.previewOne({ userId, operatorUserId });
        accounts.push({ userId, outcome: "previewed", preview });
      } catch (error) {
        accounts.push(refusalOf({ userId, error }));
      }
    }
    return { accounts };
  }

  /**
   * Suspends each person in the order named (ADR-209, decision 12). A refusal for one person is
   * that person's outcome, never the batch's: the others still run.
   */
  async suspend({
    userIds,
    reason,
    actor,
    signedBases,
  }: {
    userIds: readonly string[];
    reason: string;
    actor: AccountSuspensionActor;
    signedBases?: readonly { userId: string; basis: string; liftUnfinished?: boolean }[];
  }): Promise<AccountSuspensionBatchResult> {
    const outcomes: AccountSuspensionBatchResult["outcomes"] = [];
    for (const userId of new Set(userIds)) {
      try {
        const signed = signedBases?.find((basis) => basis.userId === userId);
        if (signed?.liftUnfinished === true) throw new AccountSuspensionLiftUnfinishedError();
        const result = await this.suspendOne({ userId, reason, actor, signedBasis: signed?.basis });
        outcomes.push({ userId, outcome: "suspended", result });
      } catch (error) {
        const refusal = refusalOf({ userId, error });
        if (refusal.code === UNEXPECTED_CODE) {
          this.deps.logger?.error({ error, userId }, "a suspension could not run");
        }
        outcomes.push(refusal);
      }
    }
    return { outcomes };
  }

  /**
   * The sign-up screening refused a company its founder created, in enforce (ADR-223): suspended
   * through the same operation, once per screening, while the review waits, no paid seat exempts
   * it and every organization is theirs alone (v21). A refusal that can pass later throws.
   */
  async suspendForRefusedCompany({
    userId,
    screeningId,
  }: {
    userId: string;
    screeningId: string;
  }): Promise<void> {
    const history = await this.deps.suspensions.findForUser({ userId });
    if (history.some((row) => suspendedFor({ row, screeningId }))) return;
    const [review] = await this.deps.organizations.findSignUpReviews({ userIds: [userId] });
    if (!review?.underReview) return;
    // Asked again now: a paid seat taken since the screening exempts the account (ADR-223 v20).
    if (!(await this.deps.organizations.isUnderReview({ userId }))) return;
    // Sharing an organization with other people leaves the founder under review for staff (v21).
    if ((await this.standing.of({ userId })).shared.length > 0) return;
    const { outcomes } = await this.suspend({
      userIds: [userId],
      reason: SIGN_UP_SCREENING_SUSPENSION_REASON,
      actor: { kind: "screening", screeningId },
    });
    const [outcome] = outcomes;
    if (outcome?.outcome === "refused" && RETRIED_REFUSALS.has(outcome.code)) {
      throw new Error(`the sign-up screening's suspension is to be retried: ${outcome.code}`);
    }
  }

  /**
   * Reruns each suspension a run left part way, with the actor it recorded: the steps are the
   * ones already approved, so no new approval is asked (ADR-209, decision 13). Out of retries,
   * the row is `failed` and the alert is logged once.
   */
  async retryStuck(): Promise<{ retried: number; failed: number }> {
    const at = this.deps.now();
    const endedBefore = at.subtract({ milliseconds: ACCOUNT_SUSPENSION_QUIET_MS });
    const rows = await this.deps.suspensions.findStuck({ endedBefore, limit: SWEEP_BATCH });
    let retried = 0;
    let failed = 0;
    for (const row of rows) {
      if (!(await this.deps.suspensions.claimRetry({ id: row.id, endedBefore, at }))) continue;
      const user = await this.deps.users.findById({ id: row.userId });
      if (!user) continue;
      retried += 1;
      const result = await this.runs.run({ user, row, actor: row.actor, retries: row.retries + 1 });
      if (result.suspension.status !== "failed") continue;
      failed += 1;
      this.deps.logger?.error(
        {
          suspensionId: row.id,
          userId: row.userId,
          failedSteps: result.suspension.failedSteps,
          retries: result.suspension.retries,
        },
        ACCOUNT_SUSPENSION_FAILED_ALERT,
      );
    }
    return { retried, failed };
  }

  /** @throws {AccountNotSuspendedError} when nothing is left to lift, or not the one signed */
  async unsuspend({
    userId,
    reason,
    operatorUserId,
    suspensionId,
  }: {
    userId: string;
    reason: string;
    operatorUserId: string;
    suspensionId?: string;
  }): Promise<AccountUnsuspensionResult> {
    const user = await this.userOf({ userId });
    return this.lifts.unsuspend({ user, reason, operatorUserId, suspensionId });
  }

  private async previewOne({
    userId,
    operatorUserId,
  }: {
    userId: string;
    operatorUserId: string;
  }): Promise<AccountSuspensionPreview> {
    const user = await this.refusalsBefore({ userId, operatorUserId });
    const [standing, [open], paidSeats] = await Promise.all([
      this.standing.of({ userId }),
      this.deps.suspensions.findOpen({ userId }),
      this.paidSeatsOf({ userId }),
    ]);
    return {
      userId,
      userEmail: user.email,
      userName: user.name,
      ownOrganizations: standing.own.map(({ organizationId, organizationName, projectIds }) => ({
        organizationId,
        organizationName,
        projects: projectIds.length,
      })),
      sharedOrganizations: [...standing.shared],
      paidSeatOrganizations: paidSeats,
      openSuspension: open ? viewOf({ row: open, userEmail: user.email }) : null,
    };
  }

  /**
   * Every step runs even when one before it failed (ADR-209, decision 2); the row names the
   * failures and stays `suspending`, so the next run, or the sweep, finishes it.
   */
  private async suspendOne({
    userId,
    reason,
    actor,
    signedBasis,
  }: {
    userId: string;
    reason: string;
    actor: AccountSuspensionActor;
    signedBasis?: string;
  }): Promise<AccountSuspensionResult> {
    const operatorUserId = actor.kind === "screening" ? null : actor.operatorUserId;
    const user = await this.refusalsBefore({ userId, operatorUserId });
    const row = await this.openRow({ user, reason, actor, signedBasis });
    return this.runs.run({ user, row, actor, retries: 0 });
  }

  /**
   * @throws {AccountSuspensionUserNotFoundError} for an id that names nobody
   * @throws {AccountSuspensionSelfRefusedError} when the operator names themself
   * @throws {AccountSuspensionOperatorRefusedError} for a platform operator
   * @throws {AccountSuspensionLiftUnfinishedError} while an earlier lift is still restoring
   */
  private async refusalsBefore({
    userId,
    operatorUserId,
  }: {
    userId: string;
    /** Null for the sign-up screening, which has no self to refuse. */
    operatorUserId: string | null;
  }): Promise<UserProfile> {
    const user = await this.userOf({ userId });
    if (operatorUserId === userId) throw new AccountSuspensionSelfRefusedError();
    if (await this.deps.users.isOperator({ userId })) {
      throw new AccountSuspensionOperatorRefusedError();
    }
    const [newest] = await this.deps.suspensions.findNewest({ userId });
    if (newest?.status === "lifting") throw new AccountSuspensionLiftUnfinishedError();
    return user;
  }
  /**
   * The open row this run finishes, or a new one. A signed basis must still hold: a rerun runs
   * only its own open row, and a new suspension is never written where a rerun was signed.
   * @throws {AccountSuspensionDecisionChangedError} when the signed basis no longer holds
   */
  private async openRow({
    user,
    reason,
    actor,
    signedBasis,
  }: {
    user: UserProfile;
    reason: string;
    actor: AccountSuspensionActor;
    signedBasis?: string;
  }): Promise<AccountSuspensionRow> {
    const [existing] = await this.deps.suspensions.findOpen({ userId: user.id });
    if (existing) {
      if (signedBasis !== undefined && suspensionBasisOf(existing) !== signedBasis) {
        throw new AccountSuspensionDecisionChangedError();
      }
      return existing;
    }
    if (signedBasis?.endsWith(":open")) throw new AccountSuspensionDecisionChangedError();
    const id = this.deps.newId();
    const created = await this.deps.suspensions.createOpen(
      {
        id,
        userId: user.id,
        reason,
        actor,
        wasDeactivated: user.deactivatedAt !== null,
        counts: ZERO_COUNTS,
        suspendedAt: this.deps.now(),
      },
      signedBasis === undefined ? undefined : newestGuardOf(signedBasis),
    );
    if (created) {
      const [mine] = await this.deps.suspensions.findById({ id });
      if (!mine) throw new Error("the suspension row was not written");
      return mine;
    }
    const [unlifted] = await this.deps.suspensions.findUnlifted({ userId: user.id });
    if (signedBasis !== undefined || unlifted === undefined) {
      throw new AccountSuspensionDecisionChangedError();
    }
    if (unlifted.status === "lifting") throw new AccountSuspensionLiftUnfinishedError();
    return unlifted;
  }
  /** The preview's paid-seat warning never refuses: an unreadable one is logged by id and empty. */
  private async paidSeatsOf({ userId }: { userId: string }): Promise<PaidSeatOrganization[]> {
    try {
      const seats = await this.deps.organizations.findPaidSeats({ userId });
      return seats.map(({ organizationId, organizationName }) => ({
        organizationId,
        organizationName,
      }));
    } catch {
      this.deps.logger?.error({ userId }, "paid seats could not be read");
      return [];
    }
  }

  private async userOf({ userId }: { userId: string }): Promise<UserProfile> {
    const user = await this.deps.users.findById({ id: userId });
    if (!user) throw new AccountSuspensionUserNotFoundError();
    return user;
  }
}

/** The newest suspension a signed basis was read over; null for one signed over none. */
function newestGuardOf(basis: string): { newestId: string | null } {
  return { newestId: basis === NO_SUSPENSION_BASIS ? null : (basis.split(":")[0] ?? null) };
}
