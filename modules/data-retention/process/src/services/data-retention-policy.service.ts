/**
 * Who may change a project's retention, and to what. Every decision here is a refusal or
 * nothing: the service either returns, or it throws the answer the settings page has always
 * shown.
 */
import {
  GROWTH_INCLUDED_RETENTION_DAYS,
  INDEFINITE_RETENTION_DAYS,
  RetentionBilledThroughBillingError,
  RetentionNotBilledError,
  RetentionDisableForbiddenError,
  RetentionLengthAbovePlanMaximumError,
  RetentionNotOnPlanError,
} from "@langwatch/data-retention-contract";
import { ProjectNotFoundError } from "@langwatch/project-contract";

import type { DataRetentionDirectoryReader } from "../app/data-retention.app.ts";
import type { RetentionPermissionsService } from "./retention-permissions.service.ts";
import type { DataRetentionPlan, RetentionPlanService } from "./retention-plan.service.ts";

/** The caller a gate is decided for, resolved once per request by the app. */
export type RetentionActor = Readonly<{ userId: string; email: string | null }>;

type DataRetentionPolicyServiceOptions = Readonly<{
  directory: DataRetentionDirectoryReader;
  permissions: RetentionPermissionsService;
  plans: Pick<RetentionPlanService, "getPlan">;
}>;

export class DataRetentionPolicyService {
  /**
   * Refuses a free plan by name. Pure — the single source of the free-tier
   * gate, over an already-resolved plan, so a caller that has the plan in hand
   * doesn't refetch it.
   */
  static assertPlanConfigurable(plan: DataRetentionPlan): void {
    if (!plan.free) {
      return;
    }

    throw new RetentionNotOnPlanError();
  }

  /** Refuses a length longer than the plan may keep data. Keep-forever is gated apart. */
  static assertWithinPlanMaximum(plan: DataRetentionPlan, retentionDays: number): void {
    if (retentionDays === INDEFINITE_RETENTION_DAYS) return;
    if (retentionDays <= plan.maxRetentionDays) return;
    throw new RetentionLengthAbovePlanMaximumError(plan.maxRetentionDays);
  }

  /** Whether `retentionDays` adds storage to the bill of an organization on `plan`. */
  static billsStorage(plan: DataRetentionPlan, retentionDays: number): boolean {
    if (!plan.billsStorage) return false;
    return (
      retentionDays === INDEFINITE_RETENTION_DAYS || retentionDays > GROWTH_INCLUDED_RETENTION_DAYS
    );
  }

  static create(options: DataRetentionPolicyServiceOptions): DataRetentionPolicyService {
    return new DataRetentionPolicyService(options);
  }

  private constructor(private readonly options: DataRetentionPolicyServiceOptions) {}

  /**
   * Whether the organization's plan unlocks per-scope overrides at all. Read
   * rather than enforced: the snapshot renders the controls off this, and the
   * gates below are what actually refuse.
   */
  async canConfigureRetention(input: {
    organizationId: string | null;
    actor: RetentionActor;
  }): Promise<boolean> {
    if (!input.organizationId) {
      return false;
    }

    const plan = await this.options.plans.getPlan({
      organizationId: input.organizationId,
      userId: input.actor.userId,
    });

    return !plan.free;
  }

  /**
   * Disabling retention (keep data indefinitely, exempt from TTL deletion) is a
   * platform-level capability, NOT a customer tier. The UI hides the option
   * from everyone else; this is the matching server-side enforcement.
   */
  async assertCanDisableRetention(input: { actor: RetentionActor }): Promise<void> {
    if (await this.options.permissions.isPlatformOperator({ userId: input.actor.userId })) {
      return;
    }

    throw new RetentionDisableForbiddenError();
  }

  /**
   * Plan-gate a scope-targeted mutation against the organization the caller named, which
   * the retention service has already proved holds the scope.
   */
  async assertPlanForScope(input: {
    actor: RetentionActor;
    organizationId: string;
  }): Promise<void> {
    const plan = await this.options.plans.getPlan({
      organizationId: input.organizationId,
      userId: input.actor.userId,
    });
    DataRetentionPolicyService.assertPlanConfigurable(plan);
  }

  /** Plan-gate a project-targeted mutation via the project's owning organization. */
  async assertPlanForProject(input: { actor: RetentionActor; projectId: string }): Promise<void> {
    const lineage = await this.options.directory.findProjectLineage({
      projectId: input.projectId,
    });
    const organizationId = lineage?.organizationId;
    if (!organizationId) {
      throw new ProjectNotFoundError("That project is no longer in an organization.");
    }

    const plan = await this.options.plans.getPlan({
      organizationId,
      userId: input.actor.userId,
    });
    DataRetentionPolicyService.assertPlanConfigurable(plan);
  }

  /**
   * The full write gate for a NEW value: the plan once, the free gate, then the plan's maximum.
   * Any paid plan may set any whole-week length from one week up to that maximum. A `scope` write
   * refuses a length that bills storage; the `billing` write sets only such a length.
   */
  async assertWriteAllowed(input: {
    actor: RetentionActor;
    organizationId: string;
    retentionDays: number;
    through: "scope" | "billing";
  }): Promise<void> {
    const plan = await this.options.plans.getPlan({
      organizationId: input.organizationId,
      userId: input.actor.userId,
    });
    DataRetentionPolicyService.assertPlanConfigurable(plan);
    DataRetentionPolicyService.assertWithinPlanMaximum(plan, input.retentionDays);
    if (
      input.through === "scope" &&
      DataRetentionPolicyService.billsStorage(plan, input.retentionDays)
    ) {
      throw new RetentionBilledThroughBillingError(input.retentionDays);
    }
    if (
      input.through === "billing" &&
      !DataRetentionPolicyService.billsStorage(plan, input.retentionDays)
    ) {
      throw new RetentionNotBilledError(input.retentionDays);
    }
  }

  /**
   * What the settings page needs from the plan: whether a billed length goes through the billing
   * write, and the longest length the plan may set.
   */
  async planLimits(input: {
    organizationId: string;
    actor: RetentionActor;
  }): Promise<{ storageBilled: boolean; maxRetentionDays: number }> {
    const plan = await this.options.plans.getPlan({
      organizationId: input.organizationId,
      userId: input.actor.userId,
    });
    return { storageBilled: plan.billsStorage, maxRetentionDays: plan.maxRetentionDays };
  }
}
