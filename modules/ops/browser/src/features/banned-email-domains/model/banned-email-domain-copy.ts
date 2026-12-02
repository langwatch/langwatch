/** The words the Banned email domains page uses for how a ban arrived (ADR-210). */
import type { BannedEmailDomainVia } from "@langwatch/organization-contract";

export const VIA_LABEL: Readonly<Record<BannedEmailDomainVia, string>> = {
  ops: "Ops screen",
  agent: "Agent, approved",
};

export const BANNED_EMAIL_DOMAINS_INTRO =
  "New sign-ups from these domains, and any subdomain, are refused with the throwaway-email message. Existing accounts are not touched.";

export const BANNED_EMAIL_DOMAINS_FLOOR =
  "Always refused, in code, and never unbanned here: example.com, example.net and example.org, anything under .example, .test, .invalid or .localhost, and the generated throwaway list (when this installation refuses throwaway addresses).";

export const UNBAN_CONSEQUENCE =
  "People with an address on this domain, and its subdomains, will be able to sign up again straight away.";
