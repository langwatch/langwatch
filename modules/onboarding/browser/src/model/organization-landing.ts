/**
 * An address that opens in the organization onboarding just set up, not in the remembered one.
 * @see specs/features/onboarding/intent-fork.feature
 * @see specs/ai-gateway/governance/org-query-param-switch.feature
 */

interface LandingOrganization {
  readonly id: string;
  readonly slug?: string | undefined;
}

/** Whether a person belongs to another organization too, so the remembered one may be that one. */
export function hasOtherOrganization({
  organizations,
  organizationId,
}: {
  organizations: readonly LandingOrganization[] | undefined;
  organizationId: string;
}): boolean {
  return organizations?.some((organization) => organization.id !== organizationId) ?? false;
}

/** The product step reads its project from its own address, so it has nothing to select. */
export function isLandingOnNamedProject(landing: string): boolean {
  return landing.includes("projectSlug=");
}

/** The Models pages show the organization's money, so they must not open in the wrong one. */
export function isLandingOnModels(landing: string): boolean {
  return landing === "/gateway/models" || landing.startsWith("/gateway/models?");
}

/** `landing` with `?org=<slug>`, which selects the organization and forgets the old project. */
export function landingInOrganization({
  landing,
  slug,
}: {
  landing: string;
  slug: string | undefined;
}): string {
  if (!slug || isLandingOnNamedProject(landing)) return landing;
  return `${landing}${landing.includes("?") ? "&" : "?"}org=${encodeURIComponent(slug)}`;
}
