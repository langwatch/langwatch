/**
 * Which listed domains a sign-up address falls under (ADR-218): a listed domain bans itself and
 * every subdomain, so sign-up asks for the domain and its parents, in the ASCII form bans store.
 * Spec: modules/organization/specs/banned-email-domains.feature
 */
import { asciiDomain } from "@langwatch/organization-contract";

/** The domain and every parent above its last label: what one banned-domain read asks for. */
export function bannedDomainCandidates({ domain }: { domain: string }): string[] {
  const ascii = asciiDomain({ domain: domain.trim().toLowerCase().replace(/\.$/, "") });
  const labels = ascii.split(".");
  return labels.slice(0, -1).map((_, start) => labels.slice(start).join("."));
}
