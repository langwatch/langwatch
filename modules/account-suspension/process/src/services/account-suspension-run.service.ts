/**
 * One run over a suspension row (ADR-209, decision 2): every step in order, each one owner's
 * `*Api` call, then the audit row and the status the run earned.
 */
import {
  ACCOUNT_SUSPENDED_AUDIT_ACTION,
  type AccountSuspensionActor,
  type AccountSuspensionCounts,
  type AccountSuspensionResult,
  type AccountSuspensionStep,
} from "@langwatch/account-suspension-contract";
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import type { AuthApi } from "@langwatch/auth-contract";
import type { AutomationApi } from "@langwatch/automation-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import { HandledError } from "@langwatch/handled-error";
import type { Logger } from "@langwatch/observability";
import {
  CannotDisableLastAdminError,
  type OrganizationApi,
} from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { Instant } from "@langwatch/time";
import type { UserApi, UserProfile } from "@langwatch/user-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import type {
  AccountSuspensionRepository,
  AccountSuspensionRow,
} from "../repositories/account-suspension.repository.ts";
import {
  ledgerActorOf,
  statusAfterRun,
  sumCounts,
  viewOf,
  ZERO_COUNTS,
} from "../rules/account-suspension.rules.ts";
import { AccountSuspensionLiftService } from "./account-suspension-lift.service.ts";
import {
  AccountSuspensionStandingService,
  type Standing,
} from "./account-suspension-standing.service.ts";

export type AccountSuspensionPeers = Readonly<{
  auth: Pick<AuthApi, "deactivateUser">;
  users: Pick<UserApi, "findById" | "isOperator" | "setSuspensionHold" | "reactivate">;
  organizations: Pick<
    OrganizationApi,
    | "organizationIdsForMember"
    | "listMembers"
    | "getMember"
    | "findProvisioningSummary"
    | "setMemberDisabled"
    | "findSignUpReviews"
    | "isUnderReview"
  >;
  projects: Pick<ProjectApi, "listIdsByOrganization">;
  apiKeys: Pick<ApiKeyApi, "revokeForSuspension" | "revokeLegacyProjectKeys">;
  gateway: Pick<GatewayApi, "revokeOrganizationVirtualKeys" | "revokeVirtualKeysOfUser">;
  automation: Pick<AutomationApi, "deactivateProjectTriggers">;
  workflows: Pick<
    WorkflowApi,
    "listRunningRunners" | "stopProjectRunners" | "resumeProjectRunners"
  >;
  auditLog: Pick<AuditLogApi, "record">;
}>;

export type AccountSuspensionDeps = AccountSuspensionPeers &
  Readonly<{
    suspensions: AccountSuspensionRepository;
    now: () => Instant;
    newId: () => string;
    logger?: Pick<Logger, "error">;
  }>;

/** The steps whose scope comes from the person's standing in each organization. */
/** Reopen tries while no newer suspension owns the account, before the hold is released. */
const YIELD_ATTEMPTS = 3;
const ORGANIZATION_STEPS: ReadonlySet<AccountSuspensionStep> = new Set([
  "api_keys",
  "legacy_keys",
  "virtual_keys",
  "attributed_virtual_keys",
  "runners",
  "triggers",
  "memberships",
]);

type Run = { counts: AccountSuspensionCounts; failedSteps: AccountSuspensionStep[] };

/** The sign-up screening's suspension: it never reaches an organization others share (v21). */
function soleOnly({ row }: { row: AccountSuspensionRow }): boolean {
  return row.actor.kind === "screening";
}

/** A screening's run stops once its person shares an organization; unread, the rest failed. */
function screeningStops({
  row,
  standing,
  run,
  rest,
}: {
  row: AccountSuspensionRow;
  standing: Standing & { unknown: boolean };
  run: Run;
  rest: readonly AccountSuspensionStep[];
}): boolean {
  if (!soleOnly({ row })) return false;
  if (standing.unknown) run.failedSteps.push(...rest);
  return standing.unknown || standing.shared.length > 0;
}

export class AccountSuspensionRunService {
  private readonly standing: AccountSuspensionStandingService;
  private readonly lifts: AccountSuspensionLiftService;

  private constructor(private readonly deps: AccountSuspensionDeps) {
    this.standing = AccountSuspensionStandingService.create(deps);
    this.lifts = AccountSuspensionLiftService.create(deps);
  }

  static create(deps: AccountSuspensionDeps): AccountSuspensionRunService {
    return new AccountSuspensionRunService(deps);
  }

  /** Stops early when a lift claimed the row meanwhile; the row then says what it reached. */
  async run({
    user,
    row,
    actor,
    retries,
  }: {
    user: UserProfile;
    row: AccountSuspensionRow;
    actor: AccountSuspensionActor;
    retries: number;
  }): Promise<AccountSuspensionResult> {
    const run: Run = { counts: { ...ZERO_COUNTS }, failedSteps: [] };
    let standing = await this.standingOf({ row, userId: user.id });

    const steps = this.stepsOf({ user, row, standing, actor, run });
    for (const [index, [step, perform]] of steps.entries()) {
      if (!(await this.stillOpen({ id: row.id }))) return this.yieldToLift({ user, row, run });
      standing = await this.standingBefore({ row, userId: user.id, standing, index });
      const rest = steps.slice(index).map(([name]) => name);
      if (screeningStops({ row, standing, run, rest })) break;
      await this.attempt({ step, row, run, perform });
      const unscoped = standing.unknown && ORGANIZATION_STEPS.has(step);
      if (unscoped && !run.failedSteps.includes(step)) run.failedSteps.push(step);
    }
    if (!(await this.stillOpen({ id: row.id }))) return this.yieldToLift({ user, row, run });
    await this.attempt({
      step: "audit",
      row,
      run,
      perform: () => this.recordSuspended({ row, actor, run, standing }),
    });
    await this.deps.suspensions.finishRun({
      id: row.id,
      status: statusAfterRun({ failedSteps: run.failedSteps, retries }),
      counts: sumCounts(row.counts, run.counts),
      failedSteps: run.failedSteps,
      needsHuman: standing.shared,
      retries,
      at: this.deps.now(),
    });
    return this.resultOf({ id: row.id, user, run });
  }

  /** The steps in order, each one owner's call answering what it changed. */
  private stepsOf({
    user,
    row,
    standing,
    actor,
    run,
  }: {
    user: UserProfile;
    row: AccountSuspensionRow;
    standing: Standing;
    actor: AccountSuspensionActor;
    run: Run;
  }): (readonly [AccountSuspensionStep, () => Promise<Partial<AccountSuspensionCounts>>])[] {
    const userId = user.id;
    const ownIds = standing.own.map((org) => org.organizationId);
    const everyId = [...ownIds, ...standing.shared.map((org) => org.organizationId)];
    const projectIds = standing.own.flatMap((org) => org.projectIds);
    const ledgerActor = ledgerActorOf(actor);
    const actorUserId = ledgerActor.id;
    return [
      [
        "hold",
        async () => {
          await this.deps.users.setSuspensionHold({ id: userId, held: true, suspensionId: row.id });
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
        "legacy_keys",
        async () => ({
          legacyProjectKeys: (
            await this.deps.apiKeys.revokeLegacyProjectKeys({ projectIds, actorUserId })
          ).revoked,
        }),
      ],
      ["virtual_keys", () => this.revokeVirtualKeys({ organizationIds: ownIds, actorUserId, run })],
      [
        "attributed_virtual_keys",
        async () => ({
          attributedVirtualKeys: (
            await this.deps.gateway.revokeVirtualKeysOfUser({
              organizationIds: everyId,
              userId,
              actorUserId,
            })
          ).revoked,
        }),
      ],
      ["runners", () => this.stopRunners({ row, projectIds })],
      [
        "triggers",
        async () => ({
          triggers: (await this.deps.automation.deactivateProjectTriggers({ projectIds }))
            .deactivated,
        }),
      ],
      ["memberships", () => this.disableMemberships({ row, userId, standing, run })],
    ];
  }

  /** Counts each organization as it goes, so a later failure keeps what was already revoked. */
  private async revokeVirtualKeys({
    organizationIds,
    actorUserId,
    run,
  }: {
    organizationIds: readonly string[];
    actorUserId: string;
    run: Run;
  }): Promise<Partial<AccountSuspensionCounts>> {
    for (const organizationId of organizationIds) {
      const { revoked } = await this.deps.gateway.revokeOrganizationVirtualKeys({
        organizationId,
        actorUserId,
      });
      run.counts = { ...run.counts, virtualKeys: run.counts.virtualKeys + revoked };
    }
    return {};
  }

  /**
   * Records only the runners still running before stopping them, so a lift restarts what this
   * suspension stopped and never one someone had stopped before (ADR-209, decision 14).
   */
  private async stopRunners({
    row,
    projectIds,
  }: {
    row: AccountSuspensionRow;
    projectIds: string[];
  }): Promise<Partial<AccountSuspensionCounts>> {
    const running = await this.deps.workflows.listRunningRunners({ projectIds });
    await this.deps.suspensions.recordPrior({ id: row.id, stoppedProjectIds: running.projectIds });
    const { stopped, configured } = await this.deps.workflows.stopProjectRunners({
      projectIds: running.projectIds,
    });
    return { runners: stopped, runnersConfigured: configured };
  }

  /** A membership disabled as a lift claimed the row is enabled again, so the lift wins. */
  private async disableMemberships({
    row,
    userId,
    standing,
    run,
  }: {
    row: AccountSuspensionRow;
    userId: string;
    standing: Standing;
    run: Run;
  }): Promise<Partial<AccountSuspensionCounts>> {
    const organizationIds = standing.enabledMemberships;
    await this.deps.suspensions.recordPrior({
      id: row.id,
      disabledOrganizationIds: organizationIds,
    });
    for (const organizationId of organizationIds) {
      if (!(await this.stillOpen({ id: row.id }))) break;
      if (!(await this.disableMembership({ organizationId, userId }))) continue;
      if (!(await this.stillOpen({ id: row.id }))) break;
      run.counts = { ...run.counts, memberships: run.counts.memberships + 1 };
    }
    return {};
  }

  /**
   * False when the organization keeps the membership as its last administrator: the account is
   * retired, so it signs nobody in, and the organization is never left without one (decision 17).
   */
  private async disableMembership({
    organizationId,
    userId,
  }: {
    organizationId: string;
    userId: string;
  }): Promise<boolean> {
    try {
      await this.deps.organizations.setMemberDisabled(
        { organizationId, userId, disabled: true },
        null,
      );
      return true;
    } catch (error) {
      if (error instanceof CannotDisableLastAdminError) return false;
      throw error;
    }
  }

  private async recordSuspended({
    row,
    actor,
    run,
    standing,
  }: {
    row: AccountSuspensionRow;
    actor: AccountSuspensionActor;
    run: Run;
    standing: Standing;
  }): Promise<Partial<AccountSuspensionCounts>> {
    await this.deps.auditLog.record({
      userId: ledgerActorOf(actor).id,
      action: ACCOUNT_SUSPENDED_AUDIT_ACTION,
      targetKind: "user",
      targetId: row.userId,
      metadata: {
        suspensionId: row.id,
        reason: row.reason,
        actor,
        changed: run.counts,
        failedSteps: [...run.failedSteps],
        needsHuman: standing.shared.map((org) => org.organizationId),
      },
    });
    return {};
  }

  private async attempt({
    step,
    row,
    run,
    perform,
  }: {
    step: AccountSuspensionStep;
    row: AccountSuspensionRow;
    run: Run;
    perform: () => Promise<Partial<AccountSuspensionCounts>>;
  }): Promise<void> {
    try {
      const changed = await perform();
      run.counts = { ...run.counts, ...changed };
    } catch (error) {
      run.failedSteps.push(step);
      this.deps.logger?.error({ error, suspensionId: row.id, step }, "a suspension step failed");
    }
  }

  /** A screening's run reads the standing again before every step after the first (ADR-223 v21). */
  private async standingBefore({
    row,
    userId,
    standing,
    index,
  }: {
    row: AccountSuspensionRow;
    userId: string;
    standing: Standing & { unknown: boolean };
    index: number;
  }): Promise<Standing & { unknown: boolean }> {
    if (index === 0 || !soleOnly({ row })) return standing;
    return this.standingOf({ row, userId });
  }

  /**
   * Where the person stands, or `unknown` when an owner could not answer: every step still runs
   * on what it knows (the person's own keys), and each organization step is left failed.
   */
  private async standingOf({
    row,
    userId,
  }: {
    row: AccountSuspensionRow;
    userId: string;
  }): Promise<Standing & { unknown: boolean }> {
    try {
      return { ...(await this.standing.of({ userId })), unknown: false };
    } catch (error) {
      this.deps.logger?.error(
        { error, suspensionId: row.id },
        "a suspension could not read standing",
      );
      return { own: [], shared: [], enabledMemberships: [], unknown: true };
    }
  }

  /**
   * Hands this run's hold to a newer suspension, which did not find the account retired if this
   * run did not. When that one is already being lifted, its hold is released and a deactivation
   * this run wrote late is undone; a newer hold refuses that reactivation.
   */
  private async handHoldTo({
    user,
    row,
    newer,
  }: {
    user: UserProfile;
    row: AccountSuspensionRow;
    newer: AccountSuspensionRow;
  }): Promise<void> {
    const id = user.id;
    await this.deps.users.setSuspensionHold({
      id,
      held: true,
      suspensionId: newer.id,
      from: row.id,
    });
    const [after] = await this.deps.suspensions.findById({ id: newer.id });
    if (!after) return;
    if (!row.wasDeactivated && after.wasDeactivated) {
      await this.deps.suspensions.markFoundActive({ id: newer.id });
    }
    if (!after.liftedAt) return;
    await this.deps.users.setSuspensionHold({ id, held: false, suspensionId: newer.id });
    if (row.wasDeactivated) return;
    const actor = after.liftedByUserId
      ? { type: "user" as const, id: after.liftedByUserId }
      : ledgerActorOf(row.actor);
    try {
      await this.deps.users.reactivate({ id, actor });
    } catch (error) {
      if (!HandledError.isHandled(error) || error.code !== "user_suspended") throw error;
    }
  }

  /**
   * A lift claimed the row during this run: the lift is reopened and run again, so whatever this
   * run wrote after it is given back. A newer suspension refuses the reopen and is handed the
   * hold; one that finished meanwhile lets the reopen through on the next try (decisions 15-19).
   */
  private async yieldToLift({
    user,
    row,
    run,
  }: {
    user: UserProfile;
    row: AccountSuspensionRow;
    run: Run;
  }): Promise<AccountSuspensionResult> {
    for (let attempt = 0; attempt < YIELD_ATTEMPTS; attempt++) {
      if (await this.deps.suspensions.reopenLift({ id: row.id })) {
        const [current] = await this.deps.suspensions.findById({ id: row.id });
        await this.lifts.unsuspend({
          user,
          reason: current?.liftReason ?? row.reason,
          operatorUserId: current?.liftedByUserId ?? ledgerActorOf(row.actor).id,
          suspensionId: row.id,
        });
        return this.resultOf({ id: row.id, user, run });
      }
      const [newer] = await this.deps.suspensions.findUnlifted({ userId: user.id });
      if (newer && newer.id !== row.id) {
        await this.handHoldTo({ user, row, newer });
        return this.resultOf({ id: row.id, user, run });
      }
    }
    await this.deps.users.setSuspensionHold({ id: user.id, held: false, suspensionId: row.id });
    return this.resultOf({ id: row.id, user, run });
  }

  private async stillOpen({ id }: { id: string }): Promise<boolean> {
    const [row] = await this.deps.suspensions.findById({ id });
    return row !== undefined && row.liftedAt === null;
  }

  private async resultOf({
    id,
    user,
    run,
  }: {
    id: string;
    user: UserProfile;
    run: Run;
  }): Promise<AccountSuspensionResult> {
    const [row] = await this.deps.suspensions.findById({ id });
    if (!row) throw new Error("the suspension row disappeared");
    return { suspension: viewOf({ row, userEmail: user.email }), changed: run.counts };
  }
}
