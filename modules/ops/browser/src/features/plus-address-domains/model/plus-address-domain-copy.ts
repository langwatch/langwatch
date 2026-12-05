/** The words the "Allowed plus-address domains" section uses (ADR-221). */
import type { PlusAddressDomainVia } from "@langwatch/organization-contract";

export const PLUS_ADDRESS_DOMAINS_HEADING = "Allowed plus-address domains";

export const PLUS_ADDRESS_DOMAINS_INTRO =
  "New accounts with a plus address (name+tag@domain) are refused unless the domain, or a parent domain, is listed here. Existing accounts are not touched.";

export const PLUS_ADDRESS_DOMAINS_NOT_ENFORCED =
  "Not enforced here: plus-address sign-ups are refused only with an enterprise licence.";

export const PLUS_ADDRESS_DOMAINS_EMPTY = "No domain allows plus addresses.";

export const REMOVE_PLUS_ADDRESS_DOMAIN_CONSEQUENCE =
  "New sign-ups with a plus address on this domain and its subdomains are refused again, unless a parent domain is still listed. Existing accounts are not touched.";

export function removePlusAddressDomainTitle({ domain }: { domain: string }): string {
  return `Stop allowing plus addresses on ${domain}?`;
}

export const PLUS_ADDRESS_VIA_LABEL: Readonly<Record<PlusAddressDomainVia, string>> = {
  ops: "Ops screen",
  agent: "Agent, approved",
  seed: "Migration",
};
