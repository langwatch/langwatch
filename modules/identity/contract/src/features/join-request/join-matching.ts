import { extractIdentifierDomain, normalizeIdentifierValue } from "../../identifier.ts";
import type { JoinRequestOrigin } from "./join-request.ts";

/** Determines which organizations will accept an address for joining based on domain verification,
 * member status, and join settings. See ADR-117 D12 for the security model.
 */

/**
 * Joining, as an organization has set it. `auto` is never inferred — an
 * administrator turns it on and names the domain.
 */
export const DOMAIN_JOIN_SETTINGS = ["off", "request", "auto"] as const;
export type DomainJoinSetting = (typeof DOMAIN_JOIN_SETTINGS)[number];

/** What a newly created self-serve organization starts on. */
export const DEFAULT_DOMAIN_JOIN_SETTING: DomainJoinSetting = "request";

/**
 * The seat a person admitted without an invitation receives (ADR-171): a
 * domain join or an SSO-admitted login. Invitations name their own role.
 */
export const JOINER_ROLES = ["MEMBER", "DEVELOPER"] as const;
export type JoinerRole = (typeof JOINER_ROLES)[number];
export const DEFAULT_JOINER_ROLE: JoinerRole = "MEMBER";

/** The stored joiner seat narrowed to the two the setting allows; anything else is the default. */
export function readJoinerRole(stored: string | null | undefined): JoinerRole {
  return (JOINER_ROLES as readonly string[]).includes(stored ?? "")
    ? (stored as JoinerRole)
    : DEFAULT_JOINER_ROLE;
}

/**
 * The seat a join lands in (ADR-171 v6): the joiner seat for a request made on
 * the web, a Developer for one made from the terminal. Pure, so the automatic
 * path decides from the request in hand before any projection row exists.
 */
export function seatForJoiner({
  origin,
  joinerRole,
}: {
  origin: JoinRequestOrigin;
  joinerRole: JoinerRole;
}): JoinerRole {
  return origin === "cli" ? "DEVELOPER" : joinerRole;
}

/**
 * Asking to join needs ONE member holding a verified address on the domain:
 * the ask reveals nothing on its own and an admin gates the outcome.
 */
export const JOIN_REQUEST_VERIFIED_MEMBER_THRESHOLD = 1;

/**
 * Auto-join needs a second verified member as corroboration: one colleague at
 * a personal-looking address is not proof a company owns the domain.
 */

/** A maintained deny-list of consumer email providers to prevent public addresses from enabling org
 * matching or automatic joining. Prevents exposing who works where by matching strangers.
 */
export const PUBLIC_EMAIL_DOMAINS: readonly string[] = [
  "126.com",
  "163.com",
  "aol.com",
  "duck.com",
  "fastmail.com",
  "free.fr",
  "freenet.de",
  "gmail.com",
  "gmx.at",
  "gmx.ch",
  "gmx.com",
  "gmx.de",
  "gmx.net",
  "googlemail.com",
  "hey.com",
  "hotmail.be",
  "hotmail.co.uk",
  "hotmail.com",
  "hotmail.de",
  "hotmail.es",
  "hotmail.fr",
  "hotmail.it",
  "hotmail.nl",
  "icloud.com",
  "laposte.net",
  "libero.it",
  "live.be",
  "live.co.uk",
  "live.com",
  "live.de",
  "live.fr",
  "live.it",
  "live.nl",
  "mac.com",
  "mail.com",
  "mail.ru",
  "me.com",
  "msn.com",
  "naver.com",
  "orange.fr",
  "outlook.com",
  "outlook.de",
  "outlook.es",
  "outlook.fr",
  "outlook.it",
  "pm.me",
  "proton.me",
  "protonmail.com",
  "qq.com",
  "rediffmail.com",
  "seznam.cz",
  "sfr.fr",
  "t-online.de",
  "uol.com.br",
  "wanadoo.fr",
  "web.de",
  "yahoo.ca",
  "yahoo.co.jp",
  "yahoo.co.uk",
  "yahoo.com",
  "yahoo.com.au",
  "yahoo.com.br",
  "yahoo.de",
  "yahoo.es",
  "yahoo.fr",
  "yahoo.it",
  "yandex.com",
  "yandex.ru",
  "ymail.com",
  "zoho.com",
];

const PUBLIC_EMAIL_DOMAIN_SET = new Set(PUBLIC_EMAIL_DOMAINS);

/** Checks if a domain is a consumer mail provider using the same normalization as attach-time
 * processing. Subdomains are not treated as public.
 */
export function isPublicEmailDomain(domain: string): boolean {
  return PUBLIC_EMAIL_DOMAIN_SET.has(domain.trim().toLowerCase());
}

/**
 * The domain a join decision is made on, normalized exactly as attach-time
 * does (NFKC fold, lowercase, trim, plus-tag stripped). Null when not
 * email-shaped.
 */
export function extractJoinDomain(email: string): string | null {
  return extractIdentifierDomain(normalizeIdentifierValue(email));
}

/** One organization, as the matcher needs to see it. Everything here is a
 *  count or a flag: no member of any organization is ever named to make a
 *  join decision. */
export interface JoinCandidateOrganization {
  organizationId: string;
  name: string;
  domainJoin: DomainJoinSetting;
  /** True when an ACTIVE SSO connection already admits this domain. Its own
   *  provisioning is the way in, so joining is not offered beside it. */
  connectionAdmitsDomain: boolean;
  /** Members holding a VERIFIED identifier on the looked-up domain.
   *  Unverified addresses are not evidence and do not count. */
  verifiedMembersOnDomain: number;
  /** Total members, for the coarse colleague count. */
  memberCount: number;
  /** The domains an administrator named when turning automatic joining on.
   *  Empty means automatic joining admits nobody, whatever the setting says. */
  autoJoinDomains: readonly string[];
  /**
   * A live proof this organization CONTROLS the domain (ADR-123), which is
   * what authorizes walking straight in. Verified members are not that, and
   * a lapsed proof reads as none.
   */
  domainProved: boolean;
}

/** What is safe to say about an organization to somebody who is not in it:
 *  its name, and roughly how many people are. Never a member, never a role. */
export interface JoinOffer {
  organizationId: string;
  name: string;
  /** Rounded (see {@link coarseColleagueCount}) — never the exact number. */
  colleagueCount: number;
}

/** The organization whose identity provider owns the domain: named, never counted. */
export type JoinCompanyOrganization = Pick<JoinOffer, "organizationId" | "name">;

/**
 * The decision. `none` covers every refusal identically, so a caller cannot
 * tell them apart. `sso` names the one organization whose identity provider
 * owns the domain; nothing else on it is offered beside it.
 */
export type JoinLookupDecision =
  | { outcome: "none" }
  | { outcome: "ask"; organizations: readonly JoinOffer[] }
  | { outcome: "auto"; organization: JoinOffer }
  | { outcome: "sso"; organization: JoinCompanyOrganization };

/**
 * Round a member count down to something a stranger may see: exact below ten
 * (rounding a small team to zero would say nothing), bucketed above it.
 */
export function coarseColleagueCount(memberCount: number): number {
  if (memberCount <= 0) return 0;
  if (memberCount < 10) return memberCount;
  if (memberCount < 100) return Math.floor(memberCount / 10) * 10;
  if (memberCount < 1000) return Math.floor(memberCount / 50) * 50;
  return Math.floor(memberCount / 100) * 100;
}

function offerOf(organization: JoinCandidateOrganization): JoinOffer {
  return {
    organizationId: organization.organizationId,
    name: organization.name,
    colleagueCount: coarseColleagueCount(organization.memberCount),
  };
}

export interface JoinLookupInput {
  /** The address as typed. Nothing is looked up unless it is verified. */
  email: string;
  /** Whether the person has PROVED this address. The gate, not a hint: an
   *  unverified address never reaches the organization list at all. */
  verified: boolean;
  organizations: readonly JoinCandidateOrganization[];
  /**
   * Whether this deployment may admit people automatically. Unlicensed
   * deployments fall every `auto` organization back to `request` instead.
   */
  autoJoinLicensed: boolean;
}

/**
 * Which organizations are open to an address, and whether one takes it
 * without asking. Auto-join is not a second mechanism — the request is still
 * made and approved by policy; only who resolves it differs.
 */
export function resolveJoinLookup({
  email,
  verified,
  organizations,
  autoJoinLicensed,
}: JoinLookupInput): JoinLookupDecision {
  if (!verified) return { outcome: "none" };

  const domain = extractJoinDomain(email);
  if (!domain) return { outcome: "none" };
  if (isPublicEmailDomain(domain)) return { outcome: "none" };

  // The company signs this domain in: workspaces colleagues made on their own
  // are not offered as if they were it, and two claimants name neither.
  const owners = organizations.filter((organization) => organization.connectionAdmitsDomain);
  if (owners.length > 0) {
    const [owner] = owners;
    if (owners.length > 1 || !owner || owner.domainJoin === "off") return { outcome: "none" };
    return {
      outcome: "sso",
      organization: { organizationId: owner.organizationId, name: owner.name },
    };
  }

  const open = organizations.filter((organization) =>
    organizationAdmitsDomain({ organization, domain }),
  );
  if (open.length === 0) return { outcome: "none" };

  if (autoJoinLicensed) {
    const automatic = open.filter((organization) =>
      organizationAdmitsDomainAutomatically({ organization, domain }),
    );
    // Exactly one, or nobody walks in. A domain matching two `auto`
    // organizations is a domain we cannot tell apart, and guessing which
    // company somebody works for is the one thing this must never do.
    if (automatic.length === 1 && automatic[0]) {
      return { outcome: "auto", organization: offerOf(automatic[0]) };
    }
  }

  return { outcome: "ask", organizations: largestFirst(open).map(offerOf) };
}

/**
 * The team with the most people leads: one-person organizations colleagues made on their own
 * must not bury the real one. The sort is stable, so organizations of one size keep the order
 * they came in, oldest first from the candidate read.
 */
function largestFirst(
  organizations: readonly JoinCandidateOrganization[],
): JoinCandidateOrganization[] {
  return organizations.toSorted((a, b) => b.memberCount - a.memberCount);
}

/** Whether an organization is open to a domain at all — the funnel every
 *  mode passes through, automatic included. */
export function organizationAdmitsDomain({
  organization,
  domain,
}: {
  organization: JoinCandidateOrganization;
  domain: string;
}): boolean {
  if (isPublicEmailDomain(domain)) return false;
  if (organization.connectionAdmitsDomain) return false;
  if (organization.domainJoin === "off") return false;
  return organization.verifiedMembersOnDomain >= JOIN_REQUEST_VERIFIED_MEMBER_THRESHOLD;
}

/**
 * Whether an organization admits a domain WITHOUT an admin clicking: the
 * setting is `auto`, an administrator named this exact domain, and a second
 * verified member corroborates that the company owns it.
 */
export function organizationAdmitsDomainAutomatically({
  organization,
  domain,
}: {
  organization: JoinCandidateOrganization;
  domain: string;
}): boolean {
  if (!organizationAdmitsDomain({ organization, domain })) return false;
  if (organization.domainJoin !== "auto") return false;
  if (!organization.autoJoinDomains.includes(domain)) return false;

  // A lapsed proof reads as no proof: the domain stopped vouching for new
  // people when its record stayed missing through the grace (ADR-123).
  return organization.domainProved;
}
