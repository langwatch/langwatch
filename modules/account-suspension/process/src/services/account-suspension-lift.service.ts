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
import type { UserProfile } from "@langwatch/user-contract";

import type { AccountSuspensionRow } from "../repositories/account-suspension.repository.ts";
import { viewOf } from "../rules/account-suspension.rules.ts";
import type { AccountSuspensionDeps } from "./account-suspension-run.service.ts";

type LiftDeps = Pick<
  AccountSuspensionDeps,
  "users" | "organizations" | "workflows" | "auditLog" | "suspensions" | "now" | "logger"
>;

export class AccountSuspensionLiftService {
  private constructor(private readonly deps: LiftDeps) {}

  static create(deps: LiftDeps): AccountSuspensionLiftService {
    return new AccountSuspensionLiftService(deps);
  }

  /**
   * A lift whose restore failed part way stays `lifting`, and the next unsuspend finishes it.
   * @throws {AccountNotSuspendedError} when the person has no open or lifting suspension
   */
  async unsuspend({
    user,
    reason,
    operatorUserId,
  }: {
    user: UserProfile;
    reason: string;
    operatorUserId: string;
  }): Promise<AccountUnsuspensionResult> {
    const userId = user.id;
    const row = await this.liftableOf({ userId, reason, operatorUserId });

    const failedSteps: AccountSuspensionStep[] = [];
    const membershipsNotRestored: { organizationId: string; code: string }[] = [];
    let accountReactivated = false;
    let membershipsRestored = 0;
    let runnersResumed = 0;
    const ledgerActor = { type: "user" as const, id: operatorUserId };
    const restore = async (step: AccountSuspensionStep, run: () => Promise<void>) => {
      try {
        await run();
      } catch (error) {
        failedSteps.push(step);
        this.deps.logger?.error({ error, suspensionId: row.id, step }, "a lift step failed");
      }
    };

    await restore("hold", () => this.deps.users.setSuspensionHold({ id: userId, held: false }));
    if (!row.wasDeactivated) {
      await restore("account", async () => {
        await this.deps.users.reactivate({ id: userId, actor: ledgerActor });
        accountReactivated = true;
      });
    }
    for (const organizationId of row.disabledOrganizationIds) {
      try {
        const member = await this.deps.organizations.getMember({ organizationId, userId });
        if (member.disabledAt === null) continue;
        await this.deps.organizations.setMemberDisabled(
          { organizationId, userId, disabled: false },
          null,
        );
        membershipsRestored += 1;
      } catch (error) {
        membershipsNotRestored.push({ organizationId, code: codeOf(error) });
      }
    }
    await restore("runners", async () => {
      runnersResumed = (
        await this.deps.workflows.resumeProjectRunners({ projectIds: [...row.stoppedProjectIds] })
      ).resumed;
    });
    await restore("audit", async () => {
      await this.deps.auditLog.record({
        userId: operatorUserId,
        action: ACCOUNT_SUSPENSION_LIFTED_AUDIT_ACTION,
        targetKind: "user",
        targetId: userId,
        metadata: {
          suspensionId: row.id,
          reason,
          accountReactivated,
          membershipsRestored,
          membershipsNotRestored,
          runnersResumed,
          failedSteps: [...failedSteps],
          staysOff: [...ACCOUNT_SUSPENSION_STAYS_OFF],
        },
      });
    });
    if (failedSteps.length === 0) await this.deps.suspensions.finishLift({ id: row.id });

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

  /** A lift left part way, or the open suspension this call claims, read after the claim. */
  private async liftableOf({
    userId,
    reason,
    operatorUserId,
  }: {
    userId: string;
    reason: string;
    operatorUserId: string;
  }): Promise<AccountSuspensionRow> {
    const [newest] = await this.deps.suspensions.findNewest({ userId });
    if (newest?.status === "lifting") return newest;
    const [open] = await this.deps.suspensions.findOpen({ userId });
    if (!open) throw new AccountNotSuspendedError();
    const claimed = await this.deps.suspensions.claimLift({
      id: open.id,
      liftedByUserId: operatorUserId,
      liftReason: reason,
      at: this.deps.now(),
    });
    if (!claimed) throw new AccountNotSuspendedError();
    const [lifting] = await this.deps.suspensions.findById({ id: open.id });
    return lifting ?? open;
  }
}

function codeOf(error: unknown): string {
  if (typeof error !== "object" || error === null || !("code" in error)) return "unknown";
  return typeof error.code === "string" ? error.code : "unknown";
}
