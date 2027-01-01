/**
 * The context a flag's rules are read with: an organization's creation date is filled in where an
 * age rule needs it, so no caller has to know the rule exists.
 * @see specs/ops/internal-feature-flags.feature
 */
import {
  type FeatureFlagRules,
  readNeedsOrganizationAge,
  type RuleEvaluationContext,
} from "@langwatch/feature-flag-contract";

import type { OrganizationCreatedAtCacheService } from "./organization-created-at-cache.service.ts";

type AgedRuleContext = Readonly<{
  context: RuleEvaluationContext;
  /** An age rule needed the date and it could not be read, so the rule's answer is a guess. */
  isAgeUnread: boolean;
}>;

export class OrganizationAgeContextService {
  private constructor(private readonly ages: OrganizationCreatedAtCacheService) {}

  static create({
    ages,
  }: {
    ages: OrganizationCreatedAtCacheService;
  }): OrganizationAgeContextService {
    return new OrganizationAgeContextService(ages);
  }

  async contextFor({
    rules,
    context,
    flagKey,
  }: {
    rules: FeatureFlagRules;
    context: RuleEvaluationContext;
    flagKey: string;
  }): Promise<AgedRuleContext> {
    const { organizationId, organizationCreatedAt } = context;
    const isNeeded =
      organizationCreatedAt === undefined &&
      readNeedsOrganizationAge({ rules, ctx: context, flagKey });
    if (!isNeeded || !organizationId) return { context, isAgeUnread: false };

    const read = await this.ages.readCreatedAt(organizationId);
    if (read.outcome === "read") {
      return { context: { ...context, organizationCreatedAt: read.createdAt }, isAgeUnread: false };
    }
    // An unknown date matches no age rule, so a database blip never widens a rollout.
    return { context: { ...context, organizationCreatedAt: null }, isAgeUnread: true };
  }
}
