import { extractEmailDomain, isSsoProviderMatch } from "@langwatch/auth-contract";
import { SYSTEM_ACTORS } from "@langwatch/authorization";
import {
  isNativeSocialProvider,
  requiresProviderVerifiedAddress,
} from "@langwatch/enterprise-sso-contract/sign-in-providers";
import { HandledError } from "@langwatch/handled-error";
import {
  type IdentityApi,
  NO_SESSION_CLAIMS,
  type SessionClaims,
  signInProviderForPath,
  type SsoArrivalApi,
  type SsoAuthenticationActivityApi,
  type SsoMigrationAccountLinkDecision,
  type SsoMigrationCallbackApi,
  identifierProviderFor,
  type IdentityLedgerApi,
  type LinkProposalReason,
} from "@langwatch/identity-contract";
import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";
import {
  type OrganizationApi,
  type OrganizationUserRole,
  type SignUpCardDoor,
  type SignUpProviderFacts,
  signUpRefusalFor,
  type SignUpScreeningRequest,
  type SignUpScreeningResult,
  type SignUpRefusalReason,
  type SignUpVerdict,
} from "@langwatch/organization-contract";
import { fromDate, nowInstant } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";
import type { BetterAuthOptions } from "better-auth";
import { APIError } from "better-auth/api";

import type {
  BetterAuthHookUser,
  BetterAuthHooksRepository,
} from "../../repositories/better-auth-hooks.repository.ts";
import { assertedAddressOf, linkVerdictFor } from "../../rules/link-evidence.rules.ts";
import {
  type BetterAuthSignUpDoor,
  screeningProviderOf,
  signUpDoorOfPath,
} from "../../rules/sign-up-door.rules.ts";
import type { BetterAuthAnnouncements, BetterAuthFederation } from "../better-auth.channel.ts";
import type {
  AcceptedCallbackAccount,
  SessionCallbackEvidenceChannel,
} from "./http.session-callback-evidence.channel.ts";

/**
 * The collaborators every hook in this file reaches, handed in together.
 */
export type BetterAuthHookCollaborators = Readonly<{
  federation: BetterAuthFederation;
  /** A pending invite at a domain-matched organization wins over the default membership. */
  invites: Pick<OrganizationApi, "applyPendingInvite">;
  /** The organization an SSO domain names, and the membership an auto-join writes there. */
  organizations: SsoDomainOrganizations;
  announcements: BetterAuthAnnouncements;
  /** The connection's own arrival door, asked of every federated sign-in. */
  arrivals: SsoArrivalApi;
  /** Where a sign-in through a connection is recorded as having happened. */
  ssoActivity: SsoAuthenticationActivityApi;
  /** Which of a cutover's two connections this callback belongs to. */
  ssoMigration: SsoMigrationCallbackApi;
  /** Where a refused link leaves a proposal an administrator resolves (ADR-117 §3). */
  linkProposals: LinkProposals;
  /** Where an account Better Auth wrote itself has its created fact recorded. */
  users: Pick<UserApi, "recordCreated">;
}>;

/** Organization reads and writes the hooks make through organization's own Api. */
export type SsoDomainOrganizations = Pick<
  OrganizationApi,
  "findBySsoDomain" | "createMembership" | "countMembershipsForUser"
>;

/** The one identity ledger write the account hook makes: a link proposal. */
export type LinkProposals = Pick<IdentityLedgerApi, "proposeLink">;

/** Whether the installation admits a new account for an address, and its one screening. */
export type SignUpPolicy = Readonly<{
  checkSignUp(input: Readonly<{ email: string; door?: SignUpCardDoor }>): Promise<SignUpVerdict>;
}> &
  Pick<OrganizationApi, "recordSignUpRefusal"> &
  SignUpScreeningPeer;

/** organization's one screening per sign-up (ADR-223), and the links to the account written. */
export type SignUpScreeningPeer = Pick<
  OrganizationApi,
  "screenSignUp" | "linkSignUpScreening" | "linkSignUpAccount"
>;

/**
 * This request's slot: what the provider profile said about the person, and the screening the
 * before hook made, so the after hook links that one. Empty outside a request.
 */
export type SignUpRequestScope = Readonly<{
  findProviderFacts(): SignUpProviderFacts | undefined;
  noteScreening(result: SignUpScreeningResult): void;
  findScreening(): SignUpScreeningResult | undefined;
}>;

/** A scope that keeps nothing, for a build with no request slot. */
export const NO_SIGN_UP_REQUEST_SCOPE: SignUpRequestScope = {
  findProviderFacts: () => undefined,
  noteScreening: () => undefined,
  findScreening: () => undefined,
};

const logger = createLogger("langwatch:better-auth:hooks");

/**
 * Called before a new user is created (via OAuth signup or email+password signup).
 */
export function createBeforeUserCreateHook({
  policy,
  findGoverningConnections,
  request,
}: {
  policy: SignUpPolicy;
  findGoverningConnections: FindGoverningConnections;
  request: SignUpRequestScope;
}): NonNullable<
  NonNullable<
    NonNullable<NonNullable<BetterAuthOptions["databaseHooks"]>["user"]>["create"]
  >["before"]
> {
  return async (user, context) => {
    if (user.deactivatedAt) {
      logger.warn("Blocked signup: user is deactivated");
      return false;
    }
    const path =
      context?.path === undefined ? undefined : toConcretePath(context.path, context.params);
    refuseUnvouchedProviderAddress({ path, emailVerified: user.emailVerified });
    const door = signUpDoorOfPath(path);
    await refuseRestrictedSignUp({ email: user.email, door, policy, findGoverningConnections });
    const screening = await policy.screenSignUp(socialScreeningOf({ user, request, door }));
    request.noteScreening(screening);
    await refuseClosedSignUp({ email: user.email, screening, findGoverningConnections });
    // Org auto-assignment happens in the after-create hook so that we have a
    // real user id to link with.
    return undefined;
  };
}

/** No account from an address a provider that must vouch for it did not (ADR-268 decision 3). */
function refuseUnvouchedProviderAddress({
  path,
  emailVerified,
}: {
  path: string | undefined;
  emailVerified: unknown;
}): void {
  if (path === undefined || emailVerified === true) return;
  const reading = signInProviderForPath({ path });
  if (!reading.recognized || !requiresProviderVerifiedAddress(reading.provider)) return;
  logger.warn({ provider: reading.provider }, "Refused sign-up: the provider did not vouch for it");
  throw APIError.from("FORBIDDEN", {
    code: "claude_address_unverified",
    message: "claude_address_unverified",
  });
}

/**
 * In enforce, the screening's refusal (ADR-223 decision 4); an organization's own connection
 * vouches past it as past the policy, and the account it lets in waits on review.
 */
async function refuseClosedSignUp({
  email,
  screening,
  findGoverningConnections,
}: {
  email: string;
  screening: SignUpScreeningResult;
  findGoverningConnections: FindGoverningConnections;
}): Promise<void> {
  if (screening.outcome !== "screened" || screening.screening.allowed) return;
  if ((await findGoverningConnections({ email })).length > 0) return;
  logger.warn("Refused sign-up: the sign-up screening refused it");
  const { code } = signUpRefusalFor({ reason: "closed" });
  throw APIError.from("FORBIDDEN", { code, message: code });
}

/** The one-account-per-inbox refusal, which no organization's connection vouches past. */
const RULE_REFUSALS: ReadonlySet<SignUpRefusalReason> = new Set(["inbox_taken"]);

/**
 * After the account is written: the before hook's screening, kept in the request's slot, linked
 * to the new account (ADR-223 decision 5). Outside a request, it is found again by its address.
 */
export async function linkCreatedUserScreening({
  policy,
  user,
  request,
  context,
}: {
  policy: SignUpScreeningPeer;
  user: Readonly<{ id: string; email: string; name?: string | null }>;
  request: SignUpRequestScope;
  /** The Better Auth request that wrote the account, when there was one. */
  context?: Readonly<{ path?: string; params?: Record<string, string | undefined> }> | null;
}): Promise<void> {
  // Screened or not, so erasing the account finds its address's refusal card (ADR-228).
  await policy.linkSignUpAccount({ userId: user.id, email: user.email });
  const path =
    context?.path === undefined ? undefined : toConcretePath(context.path, context.params);
  const result =
    request.findScreening() ??
    (await policy.screenSignUp(socialScreeningOf({ user, request, door: signUpDoorOfPath(path) })));
  if (result.outcome === "screened") {
    await policy.linkSignUpScreening({
      screeningId: result.screening.screeningId,
      userId: user.id,
    });
  }
}

function socialScreeningOf({
  user,
  request,
  door,
}: {
  user: Readonly<{ email: string; name?: string | null }>;
  request: SignUpRequestScope;
  door: BetterAuthSignUpDoor;
}): SignUpScreeningRequest {
  const facts = request.findProviderFacts();
  const provider = screeningProviderOf(door);
  return {
    email: user.email,
    door: "social",
    name: user.name ?? null,
    ...(facts ? { providerFacts: facts } : {}),
    ...(provider === "unnamed" ? {} : { provider }),
  };
}

/**
 * The one place every way of creating an account passes through, federated sign-in included.
 * An organization's own connection vouches for the address it governs, but never past an inbox
 * an account already holds (ADR-221). Asked with no door, so only a standing refusal is carded.
 */
async function refuseRestrictedSignUp({
  email,
  door,
  policy,
  findGoverningConnections,
}: {
  email: string;
  door: BetterAuthSignUpDoor;
  policy: SignUpPolicy;
  findGoverningConnections: FindGoverningConnections;
}): Promise<void> {
  const verdict = await policy.checkSignUp({ email });
  if (verdict.allowed) return;
  const vouched =
    !RULE_REFUSALS.has(verdict.reason) && (await findGoverningConnections({ email })).length > 0;
  if (vouched) return;
  await policy.recordSignUpRefusal({ email, door, verdict });

  logger.warn({ reason: verdict.reason }, refusalLogLine({ reason: verdict.reason }));
  // Thrown rather than returned false, so Better Auth carries the code to the
  // sign-in screen as `?error=`.
  const { code } = signUpRefusalFor({ reason: verdict.reason });
  throw APIError.from("FORBIDDEN", { code, message: code });
}

function refusalLogLine({ reason }: { reason: SignUpRefusalReason }): string {
  if (reason === "disposable_email") {
    return "Refused sign-up: the address is on a disposable email domain";
  }
  if (reason === "banned_domain") return "Refused sign-up: the address is on a banned domain";
  if (reason === "inbox_taken") return "Refused sign-up: an account already holds the inbox";
  return "Refused sign-up: the installation restricts it";
}

/**
 * Success-side announcements once the membership landed: the log line and auth's `sso_auto_added`
 * fact, which nurturing and organization's sign-up card react to (ADR-228, ADR-179).
 */
const announceSsoAutoJoin = ({
  announcements,
  user,
  org,
  inviteId,
  role,
}: {
  announcements: BetterAuthAnnouncements;
  user: { id: string; email: string; name: string };
  org: { id: string; name: string };
  inviteId: string | null;
  role: OrganizationUserRole;
}): void => {
  logger.info(
    { userId: user.id, organizationId: org.id, inviteId },
    inviteId ? "Applied pending invite on SSO signup" : "Auto-added new user to SSO organization",
  );

  announcements.ssoAutoAddNurturing({
    userId: user.id,
    organizationId: org.id,
    organizationName: org.name,
    role,
  });
};

/**
 * Membership + grant for one domain-matched organization. A pending invite wins; otherwise the
 * organization admits them on the seat its licence leaves free, as every other door does
 * (specs/licensing/seat-limit-at-provisioning.feature).
 */
const joinSsoOrganization = async ({
  collaborators,
  user,
  org,
}: {
  collaborators: BetterAuthHookCollaborators;
  user: { id: string; email: string; name: string };
  org: { id: string; name: string };
}): Promise<void> => {
  const { announcements, invites } = collaborators;
  const invite = await invites.applyPendingInvite({
    userId: user.id,
    organizationId: org.id,
    email: user.email,
  });

  if (invite.applied) {
    announceSsoAutoJoin({ announcements, user, org, inviteId: invite.inviteId, role: invite.role });
    return;
  }

  // The organization decides the seat and writes the grant that matches it, audited to the
  // domain rule: the signup is the product acting, not an administrator granting access.
  const admission = await collaborators.organizations.createMembership({
    userId: user.id,
    organizationId: org.id,
    admittedBy: {
      actor: { type: "system", id: SYSTEM_ACTORS.ssoAutoJoin },
      commandId: `sso-auto-join:${org.id}:${user.id}`,
    },
  });
  if (admission.outcome === "already-present") {
    // A concurrent callback wrote the row and finishes its own grant; a second binding would
    // leave that admission unconfirmed. Only a connection arrival resumes one left unfinished.
    logger.info(
      { userId: user.id, organizationId: org.id },
      "Auto-add SSO membership was already present (P2002) — treating as success",
    );
    return;
  }

  if (admission.pending) {
    // Held for want of any seat: no access yet, so nobody is told they joined.
    logger.info(
      { userId: user.id, organizationId: org.id },
      "Held a new user pending at an SSO organization: the licence has no seat free",
    );
    return;
  }
  announceSsoAutoJoin({ announcements, user, org, inviteId: null, role: admission.seat });
};

/**
 * Better Auth writes social and single sign-on accounts past user's mints, so the created fact
 * that carries the address to Customer.io is asked for here. A throw here fails the sign-in after
 * the commit, so a failure is logged by account id instead: the account exists either way.
 */
async function recordAccountCreated({
  users,
  userId,
}: {
  users: BetterAuthHookCollaborators["users"];
  userId: string;
}): Promise<void> {
  try {
    await users.recordCreated({ id: userId });
  } catch (err) {
    logger.error(
      { err, userId },
      "Failed to record the new account's created fact (sign-in still succeeds)",
    );
  }
}

/**
 * Called after a new user is created. Records the sign-up for nurturing and the account's created
 * fact, then auto-onboards the user into an SSO-matched organization through the organization's
 * seat-checked admission, which writes the matching grant.
 */
export const afterUserCreate = async ({
  user,
  collaborators,
}: {
  user: { id: string; email: string; name: string; emailVerified: boolean };
  collaborators: BetterAuthHookCollaborators;
}): Promise<void> => {
  // Nurturing tracks PostHog signed_up under the user id, the distinct_id posthog-js uses.
  collaborators.announcements.signUpNurturing({ userId: user.id });
  // Before the verified-email gate: an unverified sign-up is still a new account.
  await recordAccountCreated({ users: collaborators.users, userId: user.id });

  // Only a verified email proves the signup controls the mailbox an ssoDomain
  // or invite match would admit; credential signups are always created
  // emailVerified=false, so without this gate a mailbox guess at a staff-set
  // ssoDomain would win a membership. The join-request flow demands the same
  // proof (provenDomainOrRefuse) and remains the unverified user's path in.
  if (user.emailVerified !== true) return;

  const domain = extractEmailDomain(user.email);
  if (!domain) return;

  // ADR-027 site #4: domain auto-join is federation and rides the platform
  // gate. When it denies (unlicensed deployment), skip the join — but log it, because on an
  // email-mode install the gate-resolution warning is suppressed (sso-gate.ts), so a
  // staff-set ssoDomain silently losing auto-join would otherwise leave zero trace for an
  // operator debugging "why wasn't this user added to the org".
  const ssoAllowed = await collaborators.federation.platformSsoAllowed();
  if (!ssoAllowed) {
    // warn, matching the gate's own denial-resolution level in sso-gate.ts:
    // both lines have the same root cause, so an operator grepping warn for
    // "why is federation not happening" must not find only half of it.
    logger.warn(
      { domain },
      "Skipped ssoDomain auto-join: platform SSO gate denies (no genuine license)",
    );
    return;
  }

  try {
    const org = await collaborators.organizations.findBySsoDomain({ domain });
    if (!org) return;

    await joinSsoOrganization({ collaborators, user, org });
  } catch (err) {
    logger.error(
      { err, userId: user.id, domain },
      "Failed to auto-add new user to SSO organization (signup still succeeds)",
    );
  }
};

/**
 * The organization connections that govern an address (D04), asked of the sign-in router, each
 * with the METHOD it is dialled by: a grandfathered connection is reached through the broker.
 */
export type FindGoverningConnections = (input: {
  email: string;
}) => Promise<readonly { connectionId: string; methodId: string }[]>;

/**
 * A native social button pressed by somebody whose organization's connection governs their
 * address is sent to that connection: better-auth carries the message into `error_description`,
 * and the error route dials it (specs/identity/native-social-at-a-claimed-domain.feature).
 */
async function bounceNativeProviderToConnection({
  email,
  account,
  findGoverningConnections,
}: {
  email: string;
  account: { userId: string; providerId: string };
  findGoverningConnections: FindGoverningConnections;
}): Promise<void> {
  if (!isNativeSocialProvider(account.providerId)) return;
  const [governing] = await findGoverningConnections({ email });
  if (governing === undefined) return;
  const { connectionId, methodId } = governing;
  // Only a connection that dials itself: the error route dials the id this refusal carries, and
  // a brokered connection has no door under it. The legacy guard below refuses those instead.
  if (methodId !== connectionId) {
    logger.info(
      { userId: account.userId, attemptedProvider: account.providerId, connectionId, methodId },
      "Left a native social sign-in to the legacy guard: the connection is reached through the broker",
    );
    return;
  }

  logger.info(
    { userId: account.userId, attemptedProvider: account.providerId, connectionId },
    "Sent a native social sign-in to the organization's own connection",
  );
  throw APIError.from("FORBIDDEN", {
    code: "SSO_REQUIRED_BY_ORGANIZATION",
    message: connectionId,
  });
}

/**
 * A native social provider the SSO-enforced organization does not use is refused whoever presses
 * it; any other provider only on a first sign-up, since a broker mid-migration is soft-flagged.
 */
async function refuseWrongProvider({
  repo,
  userId,
  attemptedProvider,
  orgSsoProvider,
}: {
  repo: BetterAuthHooksRepository;
  userId: string;
  attemptedProvider: string;
  orgSsoProvider: string;
}): Promise<void> {
  if (
    !isNativeSocialProvider(attemptedProvider) &&
    (await repo.countAccountsForUser({ userId })) !== 0
  ) {
    return;
  }
  logger.warn(
    { userId, attemptedProvider, orgSsoProvider },
    "Refused sign-in: provider does not match SSO-enforced org",
  );
  // Throw APIError so BetterAuth surfaces the specific code in the
  // callback redirect (?error=SSO_PROVIDER_NOT_ALLOWED), which the
  // /auth/error page knows how to render with a friendly message.
  throw APIError.from("FORBIDDEN", {
    code: "SSO_PROVIDER_NOT_ALLOWED",
    message: "SSO_PROVIDER_NOT_ALLOWED",
  });
}

/** ADR-117 §3's evidence rule: asked before the `ssoDomain` rules, being none of them. */
async function refuseLinkOnInsufficientEvidence({
  repo,
  linkProposals,
  user,
  account,
}: {
  repo: BetterAuthHooksRepository;
  linkProposals: LinkProposals;
  user: BetterAuthHookUser;
  account: { providerId: string; accountId: string; idToken?: string | null };
}): Promise<void> {
  const address = assertedAddressOf({ idToken: account.idToken });
  // A provider that asserted nothing gave no evidence either way: the link proceeds as before.
  if (!address.asserted) return;
  const verdict = linkVerdictFor({
    address,
    holdsVerifiedEmail: user.emailVerified,
    attachedAccounts: await repo.countAccountsForUser({ userId: user.id }),
    attachedPasskeys: await repo.countPasskeysForUser({ userId: user.id }),
  });
  if (!verdict.refused) return;
  await recordLinkProposal({
    linkProposals,
    userId: user.id,
    providerId: account.providerId,
    providerAccountId: account.accountId,
    value: address.email,
    reason: verdict.reason,
  });
  logger.warn(
    { userId: user.id, providerId: account.providerId, reason: verdict.reason },
    "Refused a sign-in link on insufficient evidence; a proposal was recorded for an administrator",
  );
  // APIError so better-auth carries the code into the callback redirect.
  throw APIError.from("FORBIDDEN", { code: "LINK_NEEDS_APPROVAL", message: "LINK_NEEDS_APPROVAL" });
}

/** Best-effort: the refusal stands alone, so a failed proposal write never becomes a link. */
async function recordLinkProposal({
  linkProposals,
  userId,
  providerId,
  providerAccountId,
  value,
  reason,
}: {
  linkProposals: LinkProposals;
  userId: string;
  providerId: string;
  providerAccountId: string;
  value: string;
  reason: LinkProposalReason;
}): Promise<void> {
  try {
    await linkProposals.proposeLink({
      tenantId: userId,
      userId,
      commandId: generate("idcmd").toString(),
      proposalId: generate("idlink").toString(),
      connectionId: null,
      provider: identifierProviderFor(providerId),
      providerAccountId,
      value,
      reason,
      occurredAtMs: nowInstant().epochMilliseconds,
      actor: { type: "system", id: null },
    });
  } catch (error) {
    logger.error(
      { userId, providerId, reason, error },
      "Refused a sign-in link but could not record the proposal an administrator would resolve",
    );
  }
}

/**
 * Called before a new Account row is created. Ports the provider-linking and
 * pendingSsoSetup logic from the NextAuth signIn callback.
 */
export function createBeforeAccountCreateHook({
  repo,
  organizations,
  federation,
  findGoverningConnections,
  linkProposals,
}: {
  repo: BetterAuthHooksRepository;
  linkProposals: LinkProposals;
  organizations: Pick<SsoDomainOrganizations, "findBySsoDomain">;
  federation: BetterAuthFederation;
  findGoverningConnections: FindGoverningConnections;
}): NonNullable<
  NonNullable<
    NonNullable<NonNullable<BetterAuthOptions["databaseHooks"]>["account"]>["create"]
  >["before"]
> {
  return async (account) => {
    const user = await repo
      .getUserForHooks({ userId: account.userId })
      .catch(skipOn("user_not_found"));
    if (!user?.email) return;

    if (hasDeactivation(user)) {
      // signIn hook will also block this via session.create.before, but fail
      // fast to avoid leaving a stray Account row. Throw APIError so BetterAuth
      // preserves the error code in the OAuth callback redirect URL.
      throw APIError.from("FORBIDDEN", {
        code: "USER_DEACTIVATED",
        message: "USER_DEACTIVATED",
      });
    }

    await refuseLinkOnInsufficientEvidence({ repo, linkProposals, user, account });

    // ADR-027: when the platform SSO gate denies, all ssoDomain enforcement is
    // off (site #4, mirroring `afterUserCreate`).
    if (!(await federation.platformSsoAllowed())) {
      // warn for the same reason the `afterUserCreate` site does: an operator
      // grepping warn for "why is federation not happening" has to find both
      // halves of the answer, not one.
      logger.warn(
        { userId: user.id, providerId: account.providerId },
        "Skipped ssoDomain enforcement: platform SSO gate denies (no genuine license)",
      );
      return;
    }

    // The organization's own connection first; the legacy columns below answer the rest.
    await bounceNativeProviderToConnection({
      email: user.email,
      account,
      findGoverningConnections,
    });

    const domain = extractEmailDomain(user.email);
    if (!domain) return;

    const org = await organizations.findBySsoDomain({ domain });
    if (!org) return;

    const matchesSso = isSsoProviderMatch(org, {
      providerId: account.providerId,
      accountId: account.accountId,
    });

    if (matchesSso) {
      // Correct SSO provider — let BetterAuth create the Account row. Stale-row
      // reconciliation is deferred to `afterAccountCreate` so it only runs after
      // the new Account row has committed, avoiding a window where the user has
      // `pendingSsoSetup=false` and zero OAuth rows if account creation fails.
      return;
    }

    // Wrong provider for this SSO org: a native one or a first sign-up is refused,
    // an existing member on the broker is soft-blocked via the pendingSsoSetup banner.
    if (account.providerId !== "credential" && org.ssoProvider) {
      await refuseWrongProvider({
        repo,
        userId: user.id,
        attemptedProvider: account.providerId,
        orgSsoProvider: org.ssoProvider,
      });
    }

    // Existing user with wrong provider → soft block via banner.
    await repo.flagPendingSsoSetup({ userId: user.id });
    logger.info(
      {
        userId: user.id,
        attemptedProvider: account.providerId,
        orgSsoProvider: org.ssoProvider,
      },
      "Flagged existing user with pendingSsoSetup (wrong SSO provider)",
    );
  };
}

/**
 * The connection's own arrival door. The provider a sign-in arrived through
 * names the connection: a grandfathered one is keyed by the provider this
 * deployment mounted, a self-serve one by the connection the engine dialed.
 */
const admitArrival = async ({
  collaborators,
  repo,
  user,
  email,
  account,
  domain,
  assertedEmail,
  mintedSessionId,
}: {
  collaborators: BetterAuthHookCollaborators;
  repo: BetterAuthHooksRepository;
  user: { id: string; name: string | null };
  email: string;
  account: { providerId: string; accountId: string };
  domain: string;
  /** What the provider asserted in this sign-in; the stored address may have moved since. */
  assertedEmail: string | null;
  mintedSessionId: string | undefined;
}): Promise<SsoMigrationAccountLinkDecision> => {
  const migration = await decideMigrationLink({ collaborators, repo, account, userId: user.id });
  if (migration.kind === "reject") return migration;

  const connectionId =
    migration.kind === "not_migrating" ? account.providerId : migration.arrivalConnectionId;
  await collaborators.ssoActivity.record({
    connectionId,
    userId: user.id,
    providerAccountId: account.accountId,
  });
  await collaborators.arrivals.admit({
    user: { id: user.id, email, name: user.name ?? "" },
    connectionId,
    domain,
    account: { providerId: account.providerId, accountId: account.accountId },
    assertedEmail,
    mintedSessionId,
  });
  return migration;
};

/**
 * What the cutover makes of this callback. Decided from the connection log,
 * so the account rows it is weighed against travel from here: auth owns them
 * and identity decides on them.
 */
const decideMigrationLink = async ({
  collaborators,
  repo,
  account,
  userId,
}: {
  collaborators: BetterAuthHookCollaborators;
  repo: BetterAuthHooksRepository;
  account: { providerId: string; accountId: string };
  userId: string;
}): Promise<SsoMigrationAccountLinkDecision> =>
  collaborators.ssoMigration.decideAccountLink({
    userId,
    account: { providerId: account.providerId, accountId: account.accountId },
    otherAccounts: await repo.findFederatedAccountsForUser({ userId }),
  });

/**
 * Called after a new Account row is created. Runs the SSO reconciliation that
 * the before-account-create hook used to perform inline, but deferred to this hook so the cleanup
 * only commits once the new Account row exists.
 */
export const afterAccountCreate = async ({
  repo,
  account,
  assertedEmail,
  mintedSessionId,
  collaborators,
}: {
  repo: BetterAuthHooksRepository;
  account: { userId: string; providerId: string; accountId: string };
  /** The address the provider asserted in this sign-in, null when it asserted none. */
  assertedEmail: string | null;
  /** The session this sign-in already minted, where the engine committed it before this hook. */
  mintedSessionId?: string;
  collaborators: BetterAuthHookCollaborators;
}): Promise<void> => {
  try {
    if (account.providerId === "credential") return;

    const user = await repo
      .getUserForHooks({ userId: account.userId })
      .catch(skipOn("user_not_found"));
    const email = user?.email;
    if (!user || !email) return;

    const domain = extractEmailDomain(email);
    if (!domain) return;

    const migration = await admitArrival({
      collaborators,
      repo,
      user,
      email,
      account,
      domain,
      assertedEmail,
      mintedSessionId,
    });
    // A pair's own callback is settled by the decision above: the legacy
    // `ssoDomain` branch below would reconcile away the other side's account.
    if (migration.kind !== "not_migrating") return;

    const org = await collaborators.organizations.findBySsoDomain({ domain });
    if (!org) return;

    const matchesSso = isSsoProviderMatch(org, {
      providerId: account.providerId,
      accountId: account.accountId,
    });
    if (!matchesSso) return;

    await repo.reconcileSsoAccounts({
      userId: user.id,
      providerId: account.providerId,
      accountId: account.accountId,
    });
  } catch (err) {
    logger.error(
      { err, userId: account.userId },
      "Failed to reconcile SSO accounts after account create",
    );
  }
};

/**
 * Called after an existing Account row is updated. On an OAuth sign-in via
 * `handleOAuthUserInfo`, BetterAuth refreshes tokens on the linked Account row
 * (`internalAdapter.updateAccount`), which fires this hook.
 */
export const afterAccountUpdate = async ({
  repo,
  account,
  assertedEmail,
  mintedSessionId,
  collaborators,
  findGoverningConnections,
}: {
  repo: BetterAuthHooksRepository;
  account: { userId: string; providerId: string; accountId: string };
  /** The address the provider asserted in this sign-in, null when it asserted none. */
  assertedEmail: string | null;
  /** The session this sign-in already minted, where the engine committed it before this hook. */
  mintedSessionId?: string;
  collaborators: BetterAuthHookCollaborators;
  findGoverningConnections: FindGoverningConnections;
}): Promise<void> => {
  // Outside the try below: a refusal its catch swallowed would admit the sign-in it stops.
  await refuseNativeProviderOnSignIn({
    repo,
    organizations: collaborators.organizations,
    account,
    federation: collaborators.federation,
    findGoverningConnections,
  });

  try {
    const user = await repo
      .getUserForHooks({ userId: account.userId })
      .catch(skipOn("user_not_found"));
    const email = user?.email;
    if (!user || !email) return;

    const domain = extractEmailDomain(email);
    if (!domain) return;

    // ASKED ON EVERY SIGN-IN. A returning member creates no account row, so
    // this is the only hook a connection that went live after they first
    // signed in ever gets to admit them through.
    const migration = await admitArrival({
      collaborators,
      repo,
      user,
      email,
      account,
      domain,
      assertedEmail,
      mintedSessionId,
    });
    if (migration.kind !== "not_migrating") return;
    if (!user.pendingSsoSetup) return;

    const org = await collaborators.organizations.findBySsoDomain({ domain });
    if (!org) return;

    const matchesSso = isSsoProviderMatch(org, {
      providerId: account.providerId,
      accountId: account.accountId,
    });
    if (!matchesSso) return;

    await repo.reconcileSsoAccounts({
      userId: user.id,
      providerId: account.providerId,
      accountId: account.accountId,
    });

    logger.info(
      { userId: user.id, providerId: account.providerId },
      "Cleared pendingSsoSetup and removed stale accounts after sign-in via correct SSO provider",
    );
  } catch (err) {
    logger.error(
      { err, userId: account.userId },
      "Failed to reconcile pendingSsoSetup after account update",
    );
  }
};

/**
 * better-auth creates an account row ONCE and only updates it on every sign-in after, so a
 * create-path guard alone would let every already-linked native holder keep signing in. Both
 * refusals, in the create path's order: the organization's connection, then the legacy columns.
 */
async function refuseNativeProviderOnSignIn({
  repo,
  organizations,
  account,
  federation,
  findGoverningConnections,
}: {
  repo: BetterAuthHooksRepository;
  organizations: Pick<SsoDomainOrganizations, "findBySsoDomain">;
  account: { userId: string; providerId: string; accountId: string };
  federation: BetterAuthFederation;
  findGoverningConnections: FindGoverningConnections;
}): Promise<void> {
  if (!isNativeSocialProvider(account.providerId)) return;
  if (!(await federation.platformSsoAllowed())) return;

  const user = await repo
    .getUserForHooks({ userId: account.userId })
    .catch(skipOn("user_not_found"));
  if (!user?.email) return;
  const domain = extractEmailDomain(user.email);
  if (!domain) return;

  await bounceNativeProviderToConnection({ email: user.email, account, findGoverningConnections });

  const org = await organizations.findBySsoDomain({ domain });
  // A provider the organization pinned is its own front door, whatever kind it is.
  if (!org?.ssoProvider || isSsoProviderMatch(org, account)) return;

  logger.warn(
    { userId: account.userId, attemptedProvider: account.providerId, path: "account_update" },
    "Refused sign-in: provider does not match SSO-enforced org",
  );
  throw APIError.from("FORBIDDEN", {
    code: "SSO_PROVIDER_NOT_ALLOWED",
    message: "SSO_PROVIDER_NOT_ALLOWED",
  });
}

/** The one path where a password mints a session
 *  (modules/auth/specs/forced-password-reset.feature). */
const PASSWORD_SIGN_IN_PATH = "/sign-in/email";
/** better-auth's code for a correct password whose user must choose a new one first. */
export const PASSWORD_RESET_REQUIRED_CODE = "PASSWORD_RESET_REQUIRED";

function hasDeactivation(user: BetterAuthHookUser | undefined): boolean {
  return user?.deactivatedAt != null;
}

export async function cannotResetPassword({
  repo,
  userId,
}: {
  repo: BetterAuthHooksRepository;
  userId: string;
}): Promise<boolean> {
  const user = await repo.getUserForHooks({ userId }).catch(skipOn("user_not_found"));
  return !user || hasDeactivation(user);
}

/**
 * Blocks deactivated users at this last layer, and refuses a way in the
 * cutover retired: a member linked before it started creates no account row,
 * so this is the only hook their sign-in passes through.
 */
export function createBeforeSessionCreateHook({
  repo,
  collaborators,
  sessionClaims,
}: {
  repo: BetterAuthHooksRepository;
  collaborators: BetterAuthHookCollaborators;
  sessionClaims: SessionMintClaims;
}): NonNullable<
  NonNullable<
    NonNullable<NonNullable<BetterAuthOptions["databaseHooks"]>["session"]>["create"]
  >["before"]
> {
  return async (session, context) => {
    const path =
      context?.path === undefined ? undefined : toConcretePath(context.path, context.params);
    const user = await repo
      .getUserForHooks({ userId: session.userId })
      .catch(skipOn("user_not_found"));
    if (hasDeactivation(user)) {
      logger.warn({ userId: session.userId }, "Blocked session create: user deactivated");
      return false;
    }
    if (user?.signupConfirmationPending) {
      logger.warn(
        { userId: session.userId },
        "Blocked session create: sign-up confirmation pending",
      );
      return false;
    }
    if (user?.passwordResetRequiredAt && path === PASSWORD_SIGN_IN_PATH) {
      logger.warn({ userId: session.userId }, "Blocked session create: password reset required");
      // Thrown with a code so the sign-in screen sends the person to choose a new password.
      throw APIError.from("FORBIDDEN", {
        code: PASSWORD_RESET_REQUIRED_CODE,
        message: PASSWORD_RESET_REQUIRED_CODE,
      });
    }

    const authentication = await collaborators.ssoMigration.authorizeAndRecordAuthentication({
      userId: session.userId,
      callbackPath: path,
      accounts: await repo.findFederatedAccountsForUser({ userId: session.userId }),
    });
    if (authentication.action === "reject") {
      logger.warn(
        { userId: session.userId, code: authentication.code },
        "Blocked session create: the connection this callback arrived through no longer authenticates",
      );
      // Thrown rather than returned false, so Better Auth carries the code to
      // the sign-in screen as `?error=` instead of a bare failure.
      throw APIError.from("FORBIDDEN", {
        code: authentication.code,
        message: authentication.code,
      });
    }
    const claims = await mintClaims({ userId: session.userId, path, context, sessionClaims });
    sessionClaims.evidence.recordMintedSession({ userId: session.userId, token: session.token });
    // An account that never signed in is minting the session its sign-up started.
    return mintedSession({ session, claims, startedBySignUp: user?.lastLoginAt === null });
  };
}

/** What the hook writes on the session row; nothing when there is nothing to record. */
function mintedSession<T extends object>({
  session,
  claims,
  startedBySignUp,
}: {
  session: T;
  claims: SessionClaims;
  startedBySignUp: boolean;
}) {
  if (claims.identifierId === null && claims.amr.length === 0 && !startedBySignUp) return undefined;
  return {
    data: {
      ...session,
      amr: [...claims.amr],
      ...(claims.identifierId === null ? {} : { identifierId: claims.identifierId }),
      ...(startedBySignUp ? { startedBySignUp: true } : {}),
    },
  };
}

/** What a session records at mint, asked of identity with this request's callback evidence. */
export type SessionMintClaims = Readonly<{
  identity: Pick<IdentityApi, "claimsForMint">;
  evidence: Pick<
    SessionCallbackEvidenceChannel,
    | "findAcceptedAccounts"
    | "recordVerifiedCallbackToken"
    | "recordAuthenticatedCallbackAccount"
    | "findSsoAccountIssuers"
    | "findSsoAssertedEmails"
    | "recordMintedSession"
    | "findMintedSessionTokens"
  >;
}>;

/** Better Auth hands the route pattern (`.../acs/:providerId`); readers need the real path. */
export function toConcretePath(
  path: string,
  params: Record<string, string | undefined> = {},
): string {
  return path.replace(/:([A-Za-z]+)/g, (whole, name: string) => params[name] ?? whole);
}

type SessionMintContext = Parameters<ReturnType<typeof createBeforeSessionCreateHook>>[1];

/**
 * Which way in minted the session and what it proved (D06), from identity's answer. A
 * failure records nothing, an ordinary session, never a refused one.
 * specs/identity/saml-existing-user-linking.feature, specs/identity/mfa-and-session-shape.feature
 */
async function mintClaims({
  userId,
  path,
  context,
  sessionClaims,
}: {
  userId: string;
  path: string | undefined;
  context: SessionMintContext;
  sessionClaims: SessionMintClaims;
}): Promise<SessionClaims> {
  if (!path) return NO_SESSION_CLAIMS;
  const reading = signInProviderForPath({ path });
  if (!reading.recognized) return NO_SESSION_CLAIMS;
  try {
    const [accepted, ...others] = sessionClaims.evidence.findAcceptedAccounts({
      providerId: reading.provider,
    });
    const callback =
      accepted && others.length === 0
        ? {
            providerAccountId: accepted.providerAccountId,
            assertedFactors: accepted.assertedFactors,
            verifiedTokenClaims: accepted.verifiedTokenClaims,
            ...(await callbackAccountFor({ userId, accepted, context })),
          }
        : undefined;
    return await sessionClaims.identity.claimsForMint({
      userId,
      path,
      ...(callback ? { callback } : {}),
    });
  } catch (error) {
    logger.warn({ error, userId }, "Session claims failed; the session records none");
    return NO_SESSION_CLAIMS;
  }
}

/**
 * The one native account row for the accepted subject, read through Better Auth's own
 * adapter so the callback's transaction sees the row it just wrote; several or none is
 * uncertain evidence and derives nothing.
 */
async function callbackAccountFor({
  userId,
  accepted,
  context,
}: {
  userId: string;
  accepted: AcceptedCallbackAccount;
  context: SessionMintContext;
}): Promise<{ account?: { accountId: string; createdAtMs: number; email: string } }> {
  const adapter = context?.context?.internalAdapter;
  if (!adapter) return {};
  const accounts = (await adapter.findAccounts(userId)).filter(
    (row) => row.providerId === accepted.providerId && row.accountId === accepted.providerAccountId,
  );
  const [account, ...others] = accounts;
  if (!account || others.length > 0) return {};
  const user = await adapter.findUserById(userId);
  if (!user?.email) return {};
  return {
    account: {
      accountId: account.id,
      createdAtMs: fromDate(account.createdAt).epochMilliseconds,
      email: user.email,
    },
  };
}

/**
 * Called after a Session is created. Updates User.lastLoginAt and fires fire-and-forget
 * nurturing hooks. The lastLoginAt update is awaited so the invariant holds immediately
 * for subsequent requests on the same session. Ported from the NextAuth session callback.
 */
export const afterSessionCreate = async ({
  repo,
  organizations,
  userId,
  isImpersonationSession = false,
  announcements,
}: {
  repo: BetterAuthHooksRepository;
  organizations: Pick<SsoDomainOrganizations, "countMembershipsForUser">;
  userId: string;
  isImpersonationSession?: boolean;
  announcements: BetterAuthAnnouncements;
}): Promise<void> => {
  // lastLoginAt is only updated for "real" sessions — not admin impersonation.
  if (!isImpersonationSession) {
    try {
      await repo.recordLastLogin({ userId });
    } catch (err) {
      logger.error({ err, userId }, "Failed to update lastLoginAt after session create");
    }
  }

  announceIfMember({
    organizations,
    userId,
    announce: () => announcements.sessionNurturing({ userId }),
    failure: "Failed to fire nurturing hooks after session create",
  });
};

/**
 * Nurturing, fire-and-forget: the request never waits on it, and a failure, thrown synchronously
 * or not, is logged rather than reaching it. Main sent nothing for a person still onboarding, so
 * no ghost person is made.
 */
function announceIfMember({
  organizations,
  userId,
  announce,
  failure,
}: {
  organizations: Pick<SsoDomainOrganizations, "countMembershipsForUser">;
  userId: string;
  announce: () => void;
  failure: string;
}): void {
  void Promise.resolve()
    .then(() => organizations.countMembershipsForUser({ userId }))
    .then((count) => {
      if (count > 0) announce();
    })
    .catch((err) => {
      logger.error({ err, userId }, failure);
    });
}

/**
 * Called after Better Auth renews a session on use (once per `updateAge`): a member of some
 * organization is announced as active, so `last_active_at` follows real use rather than only new
 * sign-ins. Fire-and-forget: the request never waits on it.
 */
export const afterSessionUpdate = ({
  organizations,
  userId,
  announcements,
}: {
  organizations: Pick<SsoDomainOrganizations, "countMembershipsForUser">;
  userId: string;
  announcements: BetterAuthAnnouncements;
}): void => {
  announceIfMember({
    organizations,
    userId,
    announce: () => announcements.sessionRenewalNurturing({ userId }),
    failure: "Failed to announce a renewed session to nurturing",
  });
};

/** The route whose session write is the daily renewal every door's `api.getSession` reads. */
const SESSION_RENEWAL_PATH = "/get-session";

/**
 * Only get-session's renewal is use: `/update-session` writes the row too, as often as a client
 * calls it, and a write with no endpoint behind it renews nothing (better-auth 1.7.28
 * `db/with-hooks.mjs` hands the endpoint context). Null is a row gone mid-update.
 */
export function createAfterSessionUpdateHook({
  organizations,
  announcements,
}: {
  organizations: Pick<SsoDomainOrganizations, "countMembershipsForUser">;
  announcements: BetterAuthAnnouncements;
}) {
  return async (
    session: { userId?: string } | null,
    context?: { path?: string } | null,
  ): Promise<void> => {
    if (!session?.userId || context?.path !== SESSION_RENEWAL_PATH) return;
    afterSessionUpdate({ organizations, userId: session.userId, announcements });
  };
}

/** Rethrows every failure but the one read's not-found `code`, which the hook skips past. */
function skipOn(code: string): (error: unknown) => undefined {
  return (error) => {
    if (HandledError.isHandled(error) && error.code === code) return undefined;
    throw error;
  };
}
