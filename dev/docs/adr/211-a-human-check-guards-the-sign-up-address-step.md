# ADR-211: A Turnstile challenge guards the sign-up address step, on only when keys are set

**Date:** 2026-12-02

**Status:** Proposed

> One-line: **`auth.requestSignUpVerification`** refuses every sign-up link request without a valid **Cloudflare Turnstile** token, before it looks the address up, verified by better-auth's own captcha plugin, and the whole check is off when the two keys are not configured.

## Context

Nothing asks whether a person or a script is signing up. Better-auth's own `/sign-up/email` is sealed (`refuseDirectEmailSignUp`), so its captcha plugin, which only sees better-auth routes, would guard a shut door. Accounts come from `auth.register` and passkey sign-up, and both first spend a single-use address proof that only `requestNewAccountVerification` (signup-verification.service.ts) issues for a new address. Self-hosted installs have no Cloudflare account and must see no challenge. Issues 1334 and 1335 change the checks beside this one.

## Decision

1. **One check, at the address step, before the address is looked up.** `requestNewAccountVerification` verifies the token right after the organization-managed refusal and before the address lookup, whatever the address holds; `checkSignUp` then runs for a new address only. Unsolved, every address gets the same refusal, so no answer tells "no account" from "unconfirmed account". The route refusal may stay first: it answers per domain, as the public `auth.route` already does. One solve per proof covers password and passkey sign-up and puts a solve in front of every confirmation mail. The challenge does not prove the caller owns the address (a person can solve it and type someone else's); the mailed link does, when its recipient redeems it. Rejected: checks on `auth.register` and the passkey ceremony (two doors, a single-use token burns across the passkey's two requests), and mounting the plugin on `/passkey/*` (breaks signed-in users adding a passkey).
2. **The plugin's verifier, no hand-rolled siteverify.** Siteverify is a message to a vendor, so a channel (`HttpSignUpChallengeChannel`, memory twin beside it) holds `captcha({ provider: "cloudflare-turnstile", secretKey, endpoints: [PATH] })` and calls its `onRequest` with a synthetic `Request` for `PATH` carrying `x-captcha-response`; a returned `Response` is a refusal, read by its code (`MISSING_RESPONSE`, `VERIFICATION_FAILED`). Any other answer (the plugin's `UNKNOWN_ERROR` when siteverify is down or unreachable) logs one error line with a stable message and throws `auth_sign_up_challenge_unavailable`, so an outage never passes and is never a generic 500. `PATH` comes from one constant used for both, so a mismatch cannot silently pass. The service asks the channel. Rejected: our own siteverify call.
3. **Off unless both keys are set.** `TURNSTILE_SITE_KEY` is an auth config leaf; `TURNSTILE_SECRET_KEY` is a secret handle resolved through `@langwatch/secrets`. The channel tier derives `{ siteKey, secretKey } | null` from both, and null means no check. The page carries the site key only when the running module holds the check: the browser projection asks `AuthApi.offersSignUpChallenge()`, as it asks `offersPasskeys()`, so a site key without its secret shows no widget. Either key alone logs a warning at boot naming the missing one.
4. **Refusal is a HandledError** with its own code, and so is an outage (503, fault `provider`, retryable); the browser shows both through the shared error presentation and resets the widget.
5. **The widget is a design-system component**, rendered once on the address step, absent when the public env carries no site key.

6. **v5: the same check guards provider sign-in and invitations.** The auth door asks it before Better Auth's `/sign-in/social` and `/sign-in/oauth2` hand a browser to its provider, so Google, GitHub, GitLab, Microsoft, Auth0 and generic OAuth starts need a fresh token in `x-turnstile-token`, for new and existing accounts alike. Organization asks `AuthApi.assertHumanCheckPassed`, through a channel bound to it (auth already depends on organization, so it is not a peer), before an invitation is accepted and before the browser's invite form sends invitations; the token rides as `captchaToken`. Refusal is `auth_human_check_failed` (403), an outage `auth_human_check_unavailable` (503, kept through the 5xx mask). The channel now answers `unavailable` as a verdict and each caller picks its code. The verifier forwards the caller's resolved address as `remoteip`. Buttons render the design-system widget with `appearance: interaction-only` and take one token per press. A flow that buys seats in place (the members-page invite form, Manage seats) holds its token before a dialog covers the widget, and with both keys set buys nothing for invitations without one (a seat-only change carries no invitation, so it is not asked); the paid checkout that invites after payment (`upgradeWithInvites`) is not asked. Untouched: `/sign-in/sso` (organization SSO, SAML), the CLI device flow, the management API's invite route (an organization key, no browser), the seat-request approval that invites on an administrator's behalf, the paid checkout that invites after payment, and resending an invitation (throttled per invitation).

7. **v6: the same check guards password sign-in.** The auth door asks it before Better Auth's `/sign-in/email`, through the same path rule and header as a provider start, so a password is looked up only for a request carrying a fresh token in `x-turnstile-token`. The rate limit stays, but a sprayer rotating addresses passes it, and a refusal comes before the lockout counter. The log-in form and the sign-up's password step, which signs the new account in, each render the widget with `appearance: interaction-only` and take one token per press. Untouched: the second step (`/two-factor/*`), password reset, passkey sign-in, and every tool that signs in to a local stack, which sets no keys.

## Constants

| name              | value                                                                                                                                                    | purpose                                                                                  |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| captcha header    | `x-captcha-response`                                                                                                                                     | the plugin's own header name                                                             |
| guarded path      | `/sign-up/address-link`                                                                                                                                  | the one entry in the plugin's `endpoints` and the synthetic request's path               |
| settings          | `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`                                                                                                             | both set turns the check on                                                              |
| refusal code      | `auth_sign_up_challenge_failed` (403)                                                                                                                    | missing or failed token                                                                  |
| outage code       | `auth_sign_up_challenge_unavailable` (503)                                                                                                               | siteverify did not answer                                                                |
| sign-in header    | `x-turnstile-token`                                                                                                                                      | carries the token on `/sign-in/social`, `/sign-in/oauth2` (v5) and `/sign-in/email` (v6) |
| human check codes | `auth_human_check_failed` (403), `auth_human_check_unavailable` (503)                                                                                    | provider starts and invitations (v5), password sign-in (v6)                              |
| outage log line   | `sign-up challenge unavailable: Turnstile siteverify did not answer` (error level)                                                                       | what an operator's alert keys on                                                         |
| test keys         | `1x00000000000000000000AA` pass, `2x00000000000000000000AB` fail (secrets `1x0000000000000000000000000000000AA` / `2x0000000000000000000000000000000AA`) | Cloudflare public test keys for tests and proof                                          |

## Invariants

| invariant                                                                                                                                   | how satisfied                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| no keys, no challenge                                                                                                                       | config null; spec scenario with no keys                              |
| a configured deployment refuses a missing, failed or replayed token                                                                         | specs plus the always-fail key                                       |
| without a solve the answer says nothing about the address                                                                                   | challenge before the lookup; spec scenario                           |
| an outage refuses, by its own code, and logs the alert's line                                                                               | channel test against a down siteverify                               |
| SSO, SAML, CLI device and signed-in passkey add are untouched                                                                               | no plugin mount; the door checks two paths only; scenarios assert it |
| with both keys, a provider start, an acceptance or a browser invite send never happens without a passed check, outside the memory tier (v5) | door and organization ask before acting; specs                       |
| with both keys, Better Auth never checks a password for a request without a passed check (v6)                                               | the door asks before `/sign-in/email`; specs                         |
| the secret never reaches the browser or `process.env` in module code                                                                        | secrets resolution only                                              |

## Assumptions

| assumption                                                                       | what breaks if false                                |
| -------------------------------------------------------------------------------- | --------------------------------------------------- |
| every new-account path first spends a proof from `requestNewAccountVerification` | a door without the check; the spec walks both doors |
| `onRequest` keeps its signature across 1.7.x                                     | the check fails closed in the unit test             |

## Gates

| path                            | reversible?         | blast radius                           | gate                                                                                                                                               |
| ------------------------------- | ------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| the check on sign-up            | yes, unset the keys | large (sign-up)                        | failing specs first, integration test with the always-fail key, haven proof with pass and fail keys                                                |
| new config keys                 | yes                 | small                                  | documented, optional                                                                                                                               |
| provider sign-in starts (v5)    | yes, unset the keys | large (every social and OAuth sign-in) | door unit specs for missing, failed, passed, unavailable and unset; installed-module test with the always-pass and always-fail keys; haven proof   |
| invitation accept and send (v5) | yes, unset the keys | medium (invites, Manage seats)         | composition specs for accept and send; screen specs per button; the token is taken before any seat is bought                                       |
| password sign-in (v6)           | yes, unset the keys | large (every password sign-in)         | door unit specs for missing, failed, passed, unavailable and unset; installed-module test with both test keys; screen specs for log-in and sign-up |

## Rejected alternatives

Hand-rolled siteverify; checks on register and the passkey ceremony; plugin mounted on better-auth routes; rate limits alone (a script moves to real mail providers); checking only a new address (v1 to v3: the lookup ran first, so an unsolved request told an unconfirmed account from none); the plugin's `allowedHostnames` and `expectedAction` (hostnames are set on the widget in the Cloudflare dashboard, a self-hosted install may serve several, and the widget has one purpose).

## Consequences

Positive: one door, one widget, self-hosted unchanged. Negative: the synthetic `Request` leans on a plugin internal, guarded by a test; an address with an unconfirmed account solves the check to get its link again. The outage alert itself is operations work outside this repository; the product supplies the code and the log line. Neutral (v1 to v4): GitHub, GitLab, Microsoft and generic OAuth sign-up were untouched like Google; v5 checks them at the door.

## Open questions

None blocking.

## Revisions

- v1 (2026-12-02, captain: Sergio Esteban): drafted after a two-lens challenge moved the check from `auth.register` to the address step.
- v2 (2026-12-02, captain: Sergio Esteban): the verifier sits in a channel rather than the service (vendor calls are channels); the page carries the site key on its own, and a site key without its secret warns at boot.
- v3 (2026-12-02, captain: Sergio Esteban): the page carries the site key only when `offersSignUpChallenge()` says the check runs, so the widget and the server check always agree; the boot warning stays.
- v4 (2026-12-02, captain: Sergio Esteban): from review, the challenge runs before the address lookup for every address, because asking it of a new address alone let an unsolved request tell "no account" from "unconfirmed account"; an outage answers its own 503 code and logs a stable line; a secret key alone warns at boot too.
- v5 (2026-12-04, captain: Sergio Esteban): social and OAuth sign-in starts, accepting an invitation and sending invitations pass the same check; generic `auth_human_check_*` codes; the verdict carries an outage; `remoteip` is sent where known.
- v6 (2026-12-09, captain: Sergio Esteban): password sign-in passes the same check at the door, after a password spray from rotating addresses passed the rate limit; the header and path rule are renamed for sign-in in general.
