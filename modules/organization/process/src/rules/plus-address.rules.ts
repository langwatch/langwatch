/**
 * What makes an address a plus address, and which allowlist entries it falls under (ADR-221): a
 * listed domain allows itself and every subdomain, read in the ASCII form the list stores.
 * Spec: specs/auth/sign-up-plus-address.feature
 */
import { bannedDomainCandidates } from "./banned-email-domain.rules.ts";

/** Whether the local part, before the last `@`, holds a `+` tag. */
export function isPlusAddress({ email }: { email: string }): boolean {
  const address = email.trim();
  const at = address.lastIndexOf("@");
  return at > 0 && address.slice(0, at).includes("+");
}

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
