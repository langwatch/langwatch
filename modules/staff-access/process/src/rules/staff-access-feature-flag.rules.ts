/**
 * How an approved agent's feature flag rule joins a flag's existing rules (ADR-222): one rule per
 * named organization, put first so it decides for that organization, every other rule kept.
 * Spec: modules/staff-access/specs/staff-access-feature-flag-rule.feature
 */
import {
  type FeatureFlagRule,
  type FeatureFlagRules,
  listFeatureFlags,
} from "@langwatch/feature-flag-contract";

/** Whether the key is a registered product flag; system flags stay with Ops. */
export function isProductFeatureFlag(flagKey: string): boolean {
  return listFeatureFlags().some((flag) => flag.key === flagKey && flag.scope === "PRODUCT");
}

/** Whether a rule targets exactly one organization and nothing else. */
function isOrganizationOnlyRule({
  rule,
  organizationId,
}: {
  rule: FeatureFlagRule;
  organizationId: string;
}): boolean {
  const keys = Object.keys(rule.match);
  return (
    keys.length === 1 &&
    keys[0] === "organizationId" &&
    rule.match.organizationId === organizationId
  );
}

/**
 * The flag's rules with one `{ organizationId }` rule per named organization first. A rule that
 * names only one of those organizations is replaced; every other rule keeps its place and order.
 */
export function withOrganizationRules({
  rules,
  organizationIds,
  enabled,
}: {
  rules: FeatureFlagRules;
  organizationIds: readonly string[];
  enabled: boolean;
}): FeatureFlagRules {
  const kept = rules.filter(
    (rule) =>
      !organizationIds.some((organizationId) => isOrganizationOnlyRule({ rule, organizationId })),
  );
  const added = organizationIds.map((organizationId) => ({ match: { organizationId }, enabled }));
  return [...added, ...kept];
}
