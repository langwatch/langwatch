/**
 * What a banned sign-up domain is (ADR-210): a lowercase domain name of at least two labels. A
 * listed domain bans itself and every subdomain, so sign-up asks for the domain and its parents.
 * Spec: modules/organization/specs/banned-email-domains.feature
 */
import {
  BANNED_EMAIL_DOMAIN_MAX_LENGTH,
  BannedEmailDomainBareSuffixError,
  BannedEmailDomainInvalidError,
} from "@langwatch/organization-contract";

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/**
 * The domain as stored: trimmed, lowercased, without a leading `@`, `*.` or dot or a trailing dot.
 * @throws {BannedEmailDomainInvalidError} for anything that is not a domain name
 * @throws {BannedEmailDomainBareSuffixError} for one label alone, such as `com`
 */
export function normaliseBannedDomain({ raw }: { raw: string }): string {
  const domain = raw
    .trim()
    .toLowerCase()
    .replace(/^@/, "")
    .replace(/^\*\./, "")
    .replace(/^\./, "")
    .replace(/\.$/, "");
  const labels = domain.split(".");
  if (
    domain.length === 0 ||
    domain.length > BANNED_EMAIL_DOMAIN_MAX_LENGTH ||
    !labels.every((label) => LABEL.test(label))
  ) {
    throw new BannedEmailDomainInvalidError({ domain: raw.trim() });
  }
  if (labels.length < 2) throw new BannedEmailDomainBareSuffixError({ domain });
  return domain;
}

/** The domain and every parent above its last label: what one banned-domain read asks for. */
export function bannedDomainCandidates({ domain }: { domain: string }): string[] {
  const labels = domain.trim().toLowerCase().replace(/\.$/, "").split(".");
  return labels.slice(0, -1).map((_, start) => labels.slice(start).join("."));
}
