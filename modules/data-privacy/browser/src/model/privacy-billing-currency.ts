/**
 * Who reads the subscription's plan, whose currency Strict's price is quoted in.
 * Spec: modules/data-privacy/specs/pii-redaction-level-picker.feature
 */

/** On Cloud, for a reader who may view the organization's plan. */
export function mayReadSubscriptionPlan({
  isSaaS,
  organizationId,
  canViewOrganization,
}: {
  isSaaS: boolean;
  organizationId: string | undefined;
  canViewOrganization: boolean;
}): boolean {
  return isSaaS && !!organizationId && canViewOrganization;
}
