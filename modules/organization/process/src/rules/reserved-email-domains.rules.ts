/**
 * Names reserved by RFC 2606 and RFC 6761 that can never receive mail, plus abused domains.
 * Kept apart from the generated disposable list, which this file never edits.
 * Spec: specs/auth/sign-up-disposable-email.feature
 */
const RESERVED_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  "example.com",
  "example.net",
  "example.org",
  // Not reserved by an RFC: refused after abuse of sign-up.
  "ripelane.com",
]);

const RESERVED_EMAIL_SUFFIXES: readonly string[] = ["example", "test", "invalid", "localhost"];

/** True for a reserved domain, a subdomain of one, or a name under a reserved suffix. */
export function isReservedEmailDomain({ domain }: { domain: string }): boolean {
  const labels = domain.trim().toLowerCase().replace(/\.$/, "").split(".");
  const suffix = labels.at(-1) ?? "";
  if (RESERVED_EMAIL_SUFFIXES.includes(suffix)) return true;
  const parents = labels.slice(0, -1).map((_, start) => labels.slice(start).join("."));
  return parents.some((candidate) => RESERVED_EMAIL_DOMAINS.has(candidate));
}
