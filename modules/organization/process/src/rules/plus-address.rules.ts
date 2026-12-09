/**
 * Which allowlist entries an address falls under (ADR-221): a listed domain exempts itself and
 * every subdomain, read in the ASCII form the list stores.
 * Spec: specs/auth/sign-up-one-account-per-inbox.feature
 */
import { bannedDomainCandidates } from "./banned-email-domain.rules.ts";

/** The address's domain, lowercase; empty when it has no `@`. */
export function addressDomain({ email }: { email: string }): string {
  const address = email.trim().toLowerCase();
  const at = address.lastIndexOf("@");
  return at === -1 ? "" : address.slice(at + 1);
}

/** The domain and every parent above its last label, as the allowlist stores them. */
export function plusAddressDomainCandidates({ email }: { email: string }): string[] {
  return bannedDomainCandidates({ domain: addressDomain({ email }) });
}
