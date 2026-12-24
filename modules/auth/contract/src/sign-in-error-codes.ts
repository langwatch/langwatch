/**
 * Which sign-in failures may reach the address bar, and what the rest become. The server decides
 * whether a code travels and the screen decides what to say about it; one list serves both, so
 * the two cannot disagree. Pure and framework-free, like `sso-path-gate.ts`.
 * @see specs/identity/sso-signin-error-boundary.feature
 */

/**
 * Better Auth's link-failure codes, folded to the screen code that has words for them. Pinned to
 * the installed library by `better-auth-link-error-codes.rules.unit.test.ts`.
 */
export const normalizeSignInErrorCode = (error: string | null | undefined): string | null => {
  if (!error) return null;
  // `email_doesn't_match` is what the 1.6 releases redirected with; links from them may linger.
  if (error === "email_does_not_match" || error === "email_doesn't_match") {
    return "DIFFERENT_EMAIL_NOT_ALLOWED";
  }
  // A link from Settings with a provider account another user holds: not a wrong-method sign-in.
  if (error === "account_already_linked_to_different_user") {
    return "ACCOUNT_LINKED_TO_ANOTHER_USER";
  }
  // The SSO plugin's OIDC callback redirects with the sign-in refusal's raw, spaced string.
  if (error === "account_not_linked" || error === "account not linked") {
    return "OAuthAccountNotLinked";
  }
  return error;
};

/** The sign-ins an organization's move to its own single sign-on refuses. */
export const CUTOVER_SIGN_IN_ERROR_CODES = [
  "SSO_LEGACY_AUTH_RETIRED",
  "SSO_MIGRATION_AUTH_NOT_ALLOWED",
  "SSO_MIGRATION_LINK_NOT_ALLOWED",
  "SSO_MIGRATION_AUTH_AMBIGUOUS",
  "SSO_MIGRATION_LINK_AMBIGUOUS",
  "SSO_MIGRATION_LINK_UNVERIFIED",
] as const;

export type CutoverSignInErrorCode = (typeof CUTOVER_SIGN_IN_ERROR_CODES)[number];

/**
 * Stable failures somebody has to act on, never retried by bouncing back to the identity
 * provider, and exactly the codes a screen has words for. So it is also the list that may cross.
 */
export const STABLE_AUTH_ERRORS = [
  "OAuthAccountNotLinked",
  "DIFFERENT_EMAIL_NOT_ALLOWED",
  // The provider account is another user's: only disconnecting it there changes the outcome.
  "ACCOUNT_LINKED_TO_ANOTHER_USER",
  "SSO_PROVIDER_NOT_ALLOWED",
  // Stable: what has to change is an administrator's decision, not the attempt.
  "LINK_NEEDS_APPROVAL",
  // Stable only as a fallback: the bounce leaves before any timer, and reaches the card only
  // when the refusal named no connection the page will dial.
  "SSO_REQUIRED_BY_ORGANIZATION",
  ...CUTOVER_SIGN_IN_ERROR_CODES,
  // The assertion gate's refusals: the provider still holds a live session, so a retry loops.
  "sso_sign_in_refused",
  "sso_assertion_without_address",
  "sso_setup_address_mismatch",
  "sso_domain_not_verified",
  "sso_domain_proof_lapsed",
  // An unconfirmed account holds the address and this sign-in cannot vouch for it: a domain
  // proof or the provider's claim has to change (sso-link-unconfirmed-local-account.feature).
  "sso_existing_account_unconfirmed",
  // The directory turned the person off: only an administrator can turn them back on.
  "sso_member_deactivated",
  // The ID token's issuer is not the connection's: the connection's issuer has to change.
  "sso_issuer_mismatch",
  // The installation's sign-up policy does not admit this address: an invitation has to change.
  "auth_sign_up_restricted",
  // The address is on a disposable email domain: a permanent address has to be used instead.
  "auth_sign_up_disposable_email",
  // An inbox an account already holds: signing in with that account is the way.
  "auth_sign_up_inbox_taken",
  // The sign-up screening refused the sign-up (ADR-223): one refusal that gives no reason.
  "auth_sign_up_closed",
  // The connection's arrival policy refused or held a newcomer: an administrator has to act.
  "identity_jit_disabled",
  "identity_link_proposed",
  // better-auth's state check: the attempt expired or began in another tab or browser. Starting
  // again is the remedy, and a bounce would start it from the same stale state.
  "state_mismatch",
  // The OAuth 2.0 refusal (RFC 6749 4.1.2.1): the person's own identity provider turned them away,
  // usually because its administrator has not assigned them to the LangWatch app. Their IT
  // administrator has to grant access; a retry or a bounce gets the same answer.
  "access_denied",
  // Claude's `access_denied`: a cancel, a Claude Enterprise account or an app still in testing
  // (ADR-268). Another way in is the remedy; a bounce would ask Claude the same question.
  "claude_sign_in_incomplete",
  // Claude did not vouch for the address, so no account is made from it (ADR-268).
  "claude_address_unverified",
  // The provider refused the person, and their organization is out of seats for them: the
  // administrators were asked to approve one, so only their answer changes the outcome.
  "seat_limit_reached",
] as const;

export const isStableAuthError = (error: string | null | undefined): boolean =>
  !!error && (STABLE_AUTH_ERRORS as readonly string[]).includes(error);

/** The codes the sign-up policy refuses a new address with; the registry has words for each. */
export const SIGN_UP_REFUSAL_CODES = [
  "auth_sign_up_restricted",
  "auth_sign_up_disposable_email",
  "auth_sign_up_inbox_taken",
  "auth_sign_up_closed",
] as const;

export const isSignUpRefusalCode = (code: string | null | undefined): boolean =>
  !!code && (SIGN_UP_REFUSAL_CODES as readonly string[]).includes(code);

/** The one code every failure we have not written down arrives as. */
export const GENERIC_SIGN_IN_ERROR_CODE = "sign_in_failed";

/** Whether this code is one of ours to hand to somebody, or one to withhold. */
export function signInErrorMayCross(code: string | null | undefined): boolean {
  return isStableAuthError(normalizeSignInErrorCode(code));
}
