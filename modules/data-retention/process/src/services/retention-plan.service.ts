import {
  MAX_RETENTION_DAYS,
  PAID_PLAN_MAX_RETENTION_DAYS,
} from "@langwatch/data-retention-contract";
import { isGrowthSeatEventPlan } from "@langwatch/enterprise-billing-contract";
import { isEnterpriseTier, type EntitlementApi } from "@langwatch/entitlement-contract";

/**
 * Organization's retention plan permissions; only the booleans affecting
 * billing/licensing leave this package to avoid coupling to plan readers.
 */
export type DataRetentionPlan = Readonly<{
  /**
   * A free plan gets the platform-wide default and may configure nothing. Every
   * write gate starts here.
   */
  free: boolean;
  /** A Growth seat plan on SaaS: a length above 90 days, or forever, adds storage to its bill. */
  billsStorage: boolean;
  /**
   * The longest length the plan may set. Enterprise and self-hosted reach the ceiling; every
   * other cloud plan stops at one year. An unrecognised tier gets the one-year cap.
   */
  maxRetentionDays: number;
}>;

/**
 * The plan behind a retention gate, reduced to the facts retention tiers on: whether it is free,
 * whether a longer length bills storage, and how long it may keep data.
 */
export class RetentionPlanService {
  static create(options: {
    entitlement: Pick<EntitlementApi, "getActivePlan">;
    isSaas: boolean;
  }): RetentionPlanService {
    return new RetentionPlanService(options.entitlement, options.isSaas);
  }

  private constructor(
    private readonly entitlement: Pick<EntitlementApi, "getActivePlan">,
    private readonly isSaas: boolean,
  ) {}

  async getPlan(input: {
    organizationId: string;
    userId: string | null;
  }): Promise<DataRetentionPlan> {
    const plan = await this.entitlement.getActivePlan({
      organizationId: input.organizationId,
      ...(input.userId ? { user: { id: input.userId } } : {}),
    });

    return {
      free: plan.free,
      billsStorage: this.isSaas && isGrowthSeatEventPlan(plan.type),
      maxRetentionDays:
        !this.isSaas || isEnterpriseTier(plan.type)
          ? MAX_RETENTION_DAYS
          : PAID_PLAN_MAX_RETENTION_DAYS,
    };
  }
}
