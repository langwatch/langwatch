/**
 * Which listed domains a sign-up address falls under (ADR-210): a listed domain bans itself and
 * every subdomain, so sign-up asks for the domain and its parents. The normaliser lives in the
 * contract, shared with staff access. Spec: modules/organization/specs/banned-email-domains.feature
 */

/** The domain and every parent above its last label: what one banned-domain read asks for. */
export function bannedDomainCandidates({ domain }: { domain: string }): string[] {
  const labels = domain.trim().toLowerCase().replace(/\.$/, "").split(".");
  return labels.slice(0, -1).map((_, start) => labels.slice(start).join("."));
}
