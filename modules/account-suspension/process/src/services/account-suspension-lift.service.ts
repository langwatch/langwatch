/**
 * The undo of a suspension (ADR-209, decisions 7 and 14): claims the lift first, so a run still
 * going stops at its next step, then gives back what this suspension recorded taking.
 */
import {
  ACCOUNT_SUSPENSION_LIFTED_AUDIT_ACTION,
  ACCOUNT_SUSPENSION_STAYS_OFF,
  AccountNotSuspendedError,
  type AccountSuspensionStep,
  type AccountUnsuspensionResult,
} from "@langwatch/account-suspension-contract";
import { HandledError } from "@langwatch/handled-error";
import type { UserProfile } from "@langwatch/user-contract";

import type { AccountSuspensionRow } from "../repositories/account-suspension.repository.ts";
import { viewOf } from "../rules/account-suspension.rules.ts";
import type { AccountSuspensionDeps } from "./account-suspension-run.service.ts";

type LiftDeps = Pick<
  AccountSuspensionDeps,
  "users" | "organizations" | "workflows" | "auditLog" | "suspensions" | "now" | "newId" | "logger"
>;

type MembershipNotRestored = { organizationId: string; code: string };

export class AccountSuspensionLiftService {
  private constructor(private readonly deps: LiftDeps) {}

  static create(deps: LiftDeps): AccountSuspensionLiftService {
    return new AccountSuspensionLiftService(deps);
  }

  /**
   * A lift whose restore failed part way stays `lifting`, and the next unsuspend finishes it. An
   * attempt overtaken by a newer one stops at its next step and never finishes the row.
   * @throws {AccountNotSuspendedError} when nothing is left to lift, or not `suspensionId`
   */
  async unsuspend({
    user,
    reason,
    operatorUserId,
    suspensionId,
  }: {
    user: UserProfile;
    reason: string;
    operatorUserId: string;
    suspensionId?: string;
  }): Promise<AccountUnsuspensionResult> {
    const userId = user.id;
    const attemptId = this.deps.newId();
    const row = await this.liftableOf({ userId, reason, operatorUserId, suspensionId, attemptId });

    const failedSteps: AccountSuspensionStep[] = [];
    let overtaken = false;
    let accountReactivated = false;
    let runnersResumed = 0;
    const ledgerActor = { type: "user" as const, id: operatorUserId };
    const restore = async (step: AccountSuspensionStep, run: () => Promise<void>) => {
      overtaken ||= !(await this.isCurrent({ id: row.id, attemptId }));
      if (overtaken) return;
      try {
        await run();
      } catch (error) {
        failedSteps.push(step);
        this.deps.logger?.error({ error, suspensionId: row.id, step }, "a lift step failed");
      }
    };

    await restore("hold", () =>
      this.deps.users.setSuspensionHold({ id: userId, held: false, suspensionId: row.id }),
    );
    if (!row.wasDeactivated) {
      await restore("account", async () => {
        await this.deps.users.reactivate({ id: userId, actor: ledgerActor });
        accountReactivated = true;
      });
    }
    let memberships = { restored: 0, notRestored: [] as MembershipNotRestored[], failed: false };
    await restore("memberships", async () => {
      memberships = await this.restoreMemberships({ row, userId });
      if (memberships.failed) failedSteps.push("memberships");
    });
    const { restored: membershipsRestored, notRestored: membershipsNotRestored } = memberships;
    await restore("runners", async () => {
      runnersResumed = (
        await this.deps.workflows.resumeProjectRunners({ projectIds: [...row.stoppedProjectIds] })
      ).resumed;
    });
    await restore("audit", () =>
      this.recordLifted({
        row,
        reason,
        operatorUserId,
        metadata: { accountReactivated, membershipsRestored, membershipsNotRestored },
        runnersResumed,
        failedSteps,
      }),
    );
    if (!overtaken && failedSteps.length === 0) {
      await this.deps.suspensions.finishLift({ id: row.id, attemptId });
    }

    const [lifted] = await this.deps.suspensions.findById({ id: row.id });
    return {
      suspension: viewOf({ row: lifted ?? row, userEmail: user.email }),
      accountReactivated,
      membershipsRestored,
      membershipsNotRestored,
      runnersResumed,
      failedSteps,
      staysOff: [...ACCOUNT_SUSPENSION_STAYS_OFF],
    };
  }

  private async recordLifted({
    row,
    reason,
    operatorUserId,
    metadata,
    runnersResumed,
    failedSteps,
  }: {
    row: AccountSuspensionRow;
    reason: string;
    operatorUserId: string;
    metadata: {
      accountReactivated: boolean;
      membershipsRestored: number;
      membershipsNotRestored: MembershipNotRestored[];
    };
    runnersResumed: number;
    failedSteps: readonly AccountSuspensionStep[];
  }): Promise<void> {
    await this.deps.auditLog.record({
      userId: operatorUserId,
      action: ACCOUNT_SUSPENSION_LIFTED_AUDIT_ACTION,
      targetKind: "user",
      targetId: row.userId,
      metadata: {
        suspensionId: row.id,
        reason,
        ...metadata,
        runnersResumed,
        failedSteps: [...failedSteps],
        staysOff: [...ACCOUNT_SUSPENSION_STAYS_OFF],
      },
    });
  }

  /** Whether `attemptId` is still the row's lift attempt, so it may write and finish. */
  private async isCurrent({ id, attemptId }: { id: string; attemptId: string }): Promise<boolean> {
    const [row] = await this.deps.suspensions.findById({ id });
    return row?.status === "lifting" && row.liftAttemptId === attemptId;
  }

  /**
   * Enables each membership the suspension disabled. A refusal (no free seat) is named for an
   * administrator; any other failure keeps the lift `lifting` for the next unsuspend.
   */
  private async restoreMemberships({
    row,
    userId,
  }: {
    row: AccountSuspensionRow;
    userId: string;
  }): Promise<{ restored: number; notRestored: MembershipNotRestored[]; failed: boolean }> {
    const notRestored: MembershipNotRestored[] = [];
    let restored = 0;
    let failed = false;
    for (const organizationId of row.disabledOrganizationIds) {
      try {
        const member = await this.deps.organizations.getMember({ organizationId, userId });
        if (member.disabledAt === null) continue;
        await this.deps.organizations.setMemberDisabled(
          { organizationId, userId, disabled: false },
          null,
        );
        restored += 1;
      } catch (error) {
        notRestored.push({ organizationId, code: codeOf(error) });
        failed ||= !isRefusal(error);
        this.deps.logger?.error(
          { error, suspensionId: row.id, organizationId },
          "a lift step failed",
        );
      }
    }
    return { restored, notRestored, failed };
  }

  /** The unlifted row this attempt takes over, or the open one it claims, read after the claim. */
  private async liftableOf({
    userId,
    reason,
    operatorUserId,
    suspensionId,
    attemptId,
  }: {
    userId: string;
    reason: string;
    operatorUserId: string;
    suspensionId?: string;
    attemptId: string;
  }): Promise<AccountSuspensionRow> {
    const [candidate] =
      suspensionId === undefined
        ? await this.deps.suspensions.findUnlifted({ userId })
        : await this.deps.suspensions.findById({ id: suspensionId });
    if (candidate === undefined || candidate.userId !== userId) {
      throw new AccountNotSuspendedError();
    }
    const taken =
      candidate.status === "lifting"
        ? await this.deps.suspensions.beginLiftAttempt({ id: candidate.id, attemptId })
        : await this.deps.suspensions.claimLift({
            id: candidate.id,
            liftedByUserId: operatorUserId,
            liftReason: reason,
            at: this.deps.now(),
            attemptId,
          });
    if (!taken) throw new AccountNotSuspendedError();
    const [lifting] = await this.deps.suspensions.findById({ id: candidate.id });
    return lifting ?? candidate;
  }
}

/** The organization said no for good (no free seat); a busy or retryable answer is not. */
function isRefusal(error: unknown): boolean {
  return HandledError.isHandled(error) && error.httpStatus < 500 && !error.retryable;
}

function codeOf(error: unknown): string {
  if (typeof error !== "object" || error === null || !("code" in error)) return "unknown";
  return typeof error.code === "string" ? error.code : "unknown";
}
