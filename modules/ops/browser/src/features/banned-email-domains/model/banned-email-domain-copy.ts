/** The words the Banned email domains page uses for how a ban arrived (ADR-210). */
import type { BannedEmailDomainVia } from "@langwatch/organization-contract";

export const VIA_LABEL: Readonly<Record<BannedEmailDomainVia, string>> = {
  ops: "Ops screen",
  agent: "Agent, approved",
};

export const BANNED_EMAIL_DOMAINS_INTRO =
  "New sign-ups from these domains, and any subdomain, are refused with the throwaway-email message. Existing accounts are not touched.";

export const BANNED_EMAIL_DOMAINS_FLOOR =
  "Refused in code while this installation refuses throwaway addresses, and never unbanned here: example.com, example.net and example.org, anything under .example, .test, .invalid or .localhost, and the generated throwaway list.";

export const UNBAN_CONSEQUENCE =
  "This removes this ban only. People with an address on this domain, and its subdomains, can sign up again unless a parent domain is also banned or another sign-up rule refuses them.";
