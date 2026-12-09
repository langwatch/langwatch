/** The words the "Allowed plus-address domains" section uses (ADR-221). */
import type { PlusAddressDomainVia } from "@langwatch/organization-contract";

export const PLUS_ADDRESS_DOMAINS_HEADING = "Allowed plus-address domains";

export const PLUS_ADDRESS_DOMAINS_INTRO =
  "One inbox gets one account: a new address is refused when an account already uses the same inbox (name+tag@, or Gmail dots). On a domain listed here, or a subdomain, plus addresses can share an inbox. Existing accounts are not touched.";

export const PLUS_ADDRESS_DOMAINS_NOT_ENFORCED =
  "Not enforced here: on a self-hosted installation it needs an enterprise licence and SIGN_UP_RESTRICT_EMAIL_ALIASES=true.";

export const PLUS_ADDRESS_DOMAINS_EMPTY = "No domain is listed.";

export const REMOVE_PLUS_ADDRESS_DOMAIN_CONSEQUENCE =
  "Plus addresses on this domain and its subdomains can no longer share an inbox, unless a parent domain is still listed. Existing accounts are not touched.";

export function removePlusAddressDomainTitle({ domain }: { domain: string }): string {
  return `Remove ${domain} from the list?`;
}

export const PLUS_ADDRESS_VIA_LABEL: Readonly<Record<PlusAddressDomainVia, string>> = {
  ops: "Ops screen",
  agent: "Agent, approved",
  seed: "Migration",
};
