import {
  GROWTH_INCLUDED_RETENTION_DAYS,
  growthRetentionDaysSchema,
  retentionCategories,
  type RetentionCategory,
} from "@langwatch/data-retention-contract";

import type { DataRetentionService } from "./data-retention.service.ts";

/**
 * A paid Growth Seat activation records retention as explicit organization policies: the
 * buyer's pick where it keeps data longer, or, without one, what Growth includes where none is set.
 * Spec: specs/billing/seat-subscription-retention-policy.feature
 */
export class SeatRetentionPolicyService {
  static create({
    rules,
  }: {
    rules: Pick<DataRetentionService, "listOrganizationRules" | "fillForScope" | "setForScope">;
  }): SeatRetentionPolicyService {
    return new SeatRetentionPolicyService(rules);
  }

  private constructor(
    private readonly rules: Pick<
      DataRetentionService,
      "listOrganizationRules" | "fillForScope" | "setForScope"
    >,
  ) {}

  /**
   * The buyer's pick fills every category and lengthens shorter rules; never shortens one.
   * Answers each category's organization retention as it now stands, written or kept.
   */
  async applyActivationRetention({
    organizationId,
    retentionDays,
  }: {
    organizationId: string;
    retentionDays?: number;
  }): Promise<OrganizationCategoryRetention[]> {
    // A value that is not a Growth option would fail on every retry: it falls back to no pick.
    const pick = growthRetentionDaysSchema.validate(retentionDays) ? retentionDays : undefined;
    const existing = await this.rules.listOrganizationRules({ organizationId });
    const covered = new Map(
      existing
        .filter((row) => row.scopeType === "ORGANIZATION" && row.scopeId === organizationId)
        .map((row) => [row.category, row.retentionDays]),
    );

    const provisioned: OrganizationCategoryRetention[] = [];
    for (const category of retentionCategories) {
      const target = {
        organizationId,
        scope: { scopeType: "ORGANIZATION" as const, scopeId: organizationId },
        category,
      };
      // A rule the organization saves after the read above stands, unless the pick is longer.
      const current =
        covered.get(category) ??
        (
          await this.rules.fillForScope({
            ...target,
            retentionDays: pick ?? GROWTH_INCLUDED_RETENTION_DAYS,
          })
        ).retentionDays;
      if (pick === undefined || !lengthens({ current, pick })) {
        provisioned.push({ category, retentionDays: current });
        continue;
      }
      await this.rules.setForScope({ ...target, retentionDays: pick });
      provisioned.push({ category, retentionDays: pick });
    }
    return provisioned;
  }
}

export type OrganizationCategoryRetention = Readonly<{
  category: RetentionCategory;
  retentionDays: number;
}>;

/** A pick replaces an existing rule only when it keeps data longer; 0 already keeps forever. */
function lengthens({ current, pick }: { current: number; pick: number }): boolean {
  return current !== 0 && pick > current;
}
