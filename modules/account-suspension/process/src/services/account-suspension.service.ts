/**
 * The one operation that suspends an abusive account, and its undo (ADR-209). Every change is
 * an owner's `*Api` call; this service decides the order, the scope and what it records.
 * Spec: modules/account-suspension/specs/account-suspension.feature
 */
import {
  ACCOUNT_SUSPENDED_AUDIT_ACTION,
  ACCOUNT_SUSPENSION_LIFTED_AUDIT_ACTION,
  ACCOUNT_SUSPENSION_STAYS_OFF,
  AccountNotSuspendedError,
  AccountSuspensionOperatorRefusedError,
  AccountSuspensionSelfRefusedError,
  AccountSuspensionUserNotFoundError,
  type AccountSuspensionActor,
  type AccountSuspensionCounts,
  type AccountSuspensionPreview,
  type AccountSuspensionResult,
  type AccountSuspensionStep,
  type AccountUnsuspensionResult,
  type SharedOrganization,
} from "@langwatch/account-suspension-contract";
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import type { AuthApi } from "@langwatch/auth-contract";
import type { AutomationApi } from "@langwatch/automation-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { Logger } from "@langwatch/observability";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { Instant } from "@langwatch/time";
import type { UserApi, UserProfile } from "@langwatch/user-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import type {
  AccountSuspensionRepository,
  AccountSuspensionRow,
} from "../repositories/account-suspension.repository.ts";
import { sumCounts, viewOf, ZERO_COUNTS } from "../rules/account-suspension.rules.ts";

/** How many other members a shared organization names in the answer. */
const OTHER_MEMBERS_SHOWN = 5;
/** Enough for any real organization; a larger one is reported shared, never sole. */
const MEMBERS_READ = 500;

export type AccountSuspensionPeers = Readonly<{
  auth: Pick<AuthApi, "deactivateUser">;
  users: Pick<UserApi, "findById" | "isOperator" | "setSuspensionHold" | "reactivate">;
  organizations: Pick<
    OrganizationApi,
    "organizationIdsForMember" | "listMembers" | "findProvisioningSummary" | "setMemberDisabled"
  >;
  projects: Pick<ProjectApi, "listIdsByOrganization">;
  apiKeys: Pick<ApiKeyApi, "revokeForSuspension">;
  gateway: Pick<GatewayApi, "revokeOrganizationVirtualKeys">;
  automation: Pick<AutomationApi, "deactivateProjectTriggers">;
  workflows: Pick<WorkflowApi, "stopProjectRunners" | "resumeProjectRunners">;
  auditLog: Pick<AuditLogApi, "record">;
}>;

type Deps = AccountSuspensionPeers &
  Readonly<{
    suspensions: AccountSuspensionRepository;
    now: () => Instant;
    newId: () => string;
    logger?: Pick<Logger, "error">;
  }>;

/** Where the person stands in each organization they belong to. */
type Standing = Readonly<{
  own: readonly { organizationId: string; organizationName: string; projectIds: string[] }[];
  shared: readonly SharedOrganization[];
  enabledMemberships: readonly string[];
}>;

export class AccountSuspensionService {
  private constructor(private readonly deps: Deps) {}

  static create(deps: Deps): AccountSuspensionService {
    return new AccountSuspensionService(deps);
  }

  /** What a suspension would change; reads only. */
  async preview({ userId }: { userId: string }): Promise<AccountSuspensionPreview> {
    const user = await this.userOf({ userId });
    const standing = await this.standingOf({ userId });
    const [open] = await this.deps.suspensions.findOpen({ userId });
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
      openSuspension: open ? viewOf({ row: open, userEmail: user.email }) : null,
    };
  }

  /**
   * Every step runs even when one before it failed (ADR-209, decision 2); the row names the
   * failures and stays `suspending`, so the next run finishes it.
   * @throws {AccountSuspensionUserNotFoundError} for an id that names nobody
   * @throws {AccountSuspensionSelfRefusedError} when the actor names the person
   * @throws {AccountSuspensionOperatorRefusedError} for a platform operator
   */
  async suspend({
    userId,
    reason,
    actor,
  }: {
    userId: string;
    reason: string;
    actor: AccountSuspensionActor;
  }): Promise<AccountSuspensionResult> {
    const user = await this.userOf({ userId });
    if (actor.operatorUserId === userId) throw new AccountSuspensionSelfRefusedError();
    if (await this.deps.users.isOperator({ userId })) {
      throw new AccountSuspensionOperatorRefusedError();
    }
    const row = await this.openRow({ user, reason, actor });
    const standing = await this.standingOf({ userId });
    const ownIds = standing.own.map((org) => org.organizationId);
    const projectIds = standing.own.flatMap((org) => org.projectIds);
    const changed: { counts: AccountSuspensionCounts } = { counts: { ...ZERO_COUNTS } };
    const failedSteps: AccountSuspensionStep[] = [];
    const ledgerActor = { type: "user" as const, id: actor.operatorUserId };

    const steps: [AccountSuspensionStep, () => Promise<Partial<AccountSuspensionCounts>>][] = [
      [
        "hold",
        async () => {
          await this.deps.users.setSuspensionHold({ id: userId, held: true });
          return {};
        },
      ],
      [
        "account",
        async () => {
          await this.deps.auth.deactivateUser({ id: userId, actor: ledgerActor });
          return { accountRetired: user.deactivatedAt === null };
        },
      ],
      [
        "api_keys",
        async () => ({
          apiKeys: (
            await this.deps.apiKeys.revokeForSuspension({ userId, organizationIds: ownIds })
          ).revoked,
        }),
      ],
      [
        "virtual_keys",
        async () => {
          let virtualKeys = 0;
          for (const organizationId of ownIds) {
            virtualKeys += (
              await this.deps.gateway.revokeOrganizationVirtualKeys({
                organizationId,
                actorUserId: actor.operatorUserId,
              })
            ).revoked;
          }
          return { virtualKeys };
        },
      ],
      [
        "runners",
        async () => {
          await this.deps.suspensions.recordPrior({ id: row.id, stoppedProjectIds: projectIds });
          const { stopped, configured } = await this.deps.workflows.stopProjectRunners({
            projectIds,
          });
          return { runners: stopped, runnersConfigured: configured };
        },
      ],
      [
        "triggers",
        async () => ({
          triggers: (await this.deps.automation.deactivateProjectTriggers({ projectIds }))
            .deactivated,
        }),
      ],
      [
        "memberships",
        async () => {
          const organizationIds = standing.enabledMemberships;
          await this.deps.suspensions.recordPrior({
            id: row.id,
            disabledOrganizationIds: organizationIds,
          });
          for (const organizationId of organizationIds) {
            await this.deps.organizations.setMemberDisabled(
              { organizationId, userId, disabled: true },
              null,
            );
          }
          return { memberships: organizationIds.length };
        },
      ],
    ];

    for (const [step, run] of steps) {
      if (!(await this.stillOpen({ id: row.id })))
        return this.resultOf({ id: row.id, user, changed });
      await this.attempt({ step, row, failedSteps, run, changed });
    }
    await this.attempt({
      step: "audit",
      row,
      failedSteps,
      changed,
      run: async () => {
        await this.deps.auditLog.record({
          userId: actor.operatorUserId,
          action: ACCOUNT_SUSPENDED_AUDIT_ACTION,
          targetKind: "user",
          targetId: userId,
          metadata: {
            suspensionId: row.id,
            reason: row.reason,
            actor,
            changed: changed.counts,
            failedSteps,
            needsHuman: standing.shared.map((org) => org.organizationId),
          },
        });
        return {};
      },
    });
    await this.deps.suspensions.finishRun({
      id: row.id,
      counts: sumCounts(row.counts, changed.counts),
      failedSteps,
      needsHuman: standing.shared,
    });
    return this.resultOf({ id: row.id, user, changed });
  }

  /**
   * Claims the lift first, so a suspension run still going stops at its next step (ADR-209,
   * decision 7), then gives back what this suspension recorded taking.
   * @throws {AccountNotSuspendedError} when the person has no open suspension
   */
  async unsuspend({
    userId,
    reason,
    operatorUserId,
  }: {
    userId: string;
    reason: string;
    operatorUserId: string;
  }): Promise<AccountUnsuspensionResult> {
    const user = await this.userOf({ userId });
    const [row] = await this.deps.suspensions.findOpen({ userId });
    if (!row) throw new AccountNotSuspendedError();
    const claimed = await this.deps.suspensions.claimLift({
      id: row.id,
      liftedByUserId: operatorUserId,
      liftReason: reason,
      at: this.deps.now(),
    });
    if (!claimed) throw new AccountNotSuspendedError();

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
          staysOff: [...ACCOUNT_SUSPENSION_STAYS_OFF],
        },
      });
    });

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

  private async attempt({
    step,
    row,
    failedSteps,
    changed,
    run,
  }: {
    step: AccountSuspensionStep;
    row: AccountSuspensionRow;
    failedSteps: AccountSuspensionStep[];
    changed: { counts: AccountSuspensionCounts };
    run: () => Promise<Partial<AccountSuspensionCounts>>;
  }): Promise<void> {
    try {
      changed.counts = { ...changed.counts, ...(await run()) };
    } catch (error) {
      failedSteps.push(step);
      this.deps.logger?.error({ error, suspensionId: row.id, step }, "a suspension step failed");
    }
  }

  private async openRow({
    user,
    reason,
    actor,
  }: {
    user: UserProfile;
    reason: string;
    actor: AccountSuspensionActor;
  }): Promise<AccountSuspensionRow> {
    const [existing] = await this.deps.suspensions.findOpen({ userId: user.id });
    if (existing) return existing;
    await this.deps.suspensions.createOpen({
      id: this.deps.newId(),
      userId: user.id,
      reason,
      actor,
      wasDeactivated: user.deactivatedAt !== null,
      counts: ZERO_COUNTS,
      suspendedAt: this.deps.now(),
    });
    const [open] = await this.deps.suspensions.findOpen({ userId: user.id });
    if (!open) throw new Error("the suspension row was not written");
    return open;
  }

  private async stillOpen({ id }: { id: string }): Promise<boolean> {
    const [row] = await this.deps.suspensions.findById({ id });
    return row !== undefined && row.liftedAt === null;
  }

  private async resultOf({
    id,
    user,
    changed,
  }: {
    id: string;
    user: UserProfile;
    changed: { counts: AccountSuspensionCounts };
  }): Promise<AccountSuspensionResult> {
    const [row] = await this.deps.suspensions.findById({ id });
    if (!row) throw new Error("the suspension row disappeared");
    return { suspension: viewOf({ row, userEmail: user.email }), changed: changed.counts };
  }

  private async userOf({ userId }: { userId: string }): Promise<UserProfile> {
    const user = await this.deps.users.findById({ id: userId });
    if (!user) throw new AccountSuspensionUserNotFoundError();
    return user;
  }

  /** An organization is the person's own when no other enabled membership is in it. */
  private async standingOf({ userId }: { userId: string }): Promise<Standing> {
    const organizationIds = await this.deps.organizations.organizationIdsForMember({
      userId,
      activeOnly: false,
    });
    const own: Standing["own"][number][] = [];
    const shared: SharedOrganization[] = [];
    const enabledMemberships: string[] = [];
    for (const organizationId of [...new Set(organizationIds)].toSorted()) {
      const [{ members }, summary, projectIds] = await Promise.all([
        this.deps.organizations.listMembers({
          organizationId,
          includeDisabled: true,
          limit: MEMBERS_READ,
        }),
        this.deps.organizations.findProvisioningSummary(organizationId),
        this.deps.projects.listIdsByOrganization({ organizationId }),
      ]);
      const organizationName = summary?.name ?? organizationId;
      const mine = members.find((member) => member.userId === userId);
      if (mine && mine.disabledAt === null) enabledMemberships.push(organizationId);
      const others = members.filter(
        (member) => member.userId !== userId && member.disabledAt === null,
      );
      if (others.length === 0 && members.length < MEMBERS_READ) {
        own.push({ organizationId, organizationName, projectIds });
        continue;
      }
      shared.push({
        organizationId,
        organizationName,
        otherActiveMembers: others.length,
        otherMembers: others
          .slice(0, OTHER_MEMBERS_SHOWN)
          .map((member) => ({ userId: member.userId, email: member.user.email })),
        projects: projectIds.length,
      });
    }
    return { own, shared, enabledMemberships };
  }
}

function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "unknown";
}
