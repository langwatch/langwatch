# ADR-211: A Turnstile challenge guards the sign-up address step, on only when keys are set

**Date:** 2026-12-02

**Status:** Proposed

> One-line: **`auth.requestSignUpVerification`** refuses a new-account request without a valid **Cloudflare Turnstile** token, verified by better-auth's own captcha plugin, and the whole check is off when the two keys are not configured.

## Context

Nothing asks whether a person or a script is signing up. Better-auth's own `/sign-up/email` is sealed (`refuseDirectEmailSignUp`), so its captcha plugin, which only sees better-auth routes, would guard a shut door. Accounts come from `auth.register` and passkey sign-up, and both first spend a single-use address proof that only `requestNewAccountVerification` (signup-verification.service.ts) issues for a new address. Self-hosted installs have no Cloudflare account and must see no challenge. Issues 1334 and 1335 change the checks beside this one.

## Decision

1. **One check, at the address step.** `requestNewAccountVerification` verifies the token before `checkSignUp`. One solve per proof covers password and passkey sign-up and puts a solve in front of every confirmation mail. The challenge does not prove the caller owns the address (a person can solve it and type someone else's); the mailed link does, when its recipient redeems it. Rejected: checks on `auth.register` and the passkey ceremony (two doors, a single-use token burns across the passkey's two requests), and mounting the plugin on `/passkey/*` (breaks signed-in users adding a passkey).
2. **The plugin's verifier, no hand-rolled siteverify.** Siteverify is a message to a vendor, so a channel (`HttpSignUpChallengeChannel`, memory twin beside it) holds `captcha({ provider: "cloudflare-turnstile", secretKey, endpoints: [PATH] })` and calls its `onRequest` with a synthetic `Request` for `PATH` carrying `x-captcha-response`; a returned `Response` is a refusal, read by its code (`MISSING_RESPONSE`, `VERIFICATION_FAILED`), and any other answer throws, so an outage never passes. `PATH` comes from one constant used for both, so a mismatch cannot silently pass. The service asks the channel. Rejected: our own siteverify call.
3. **Off unless both keys are set.** `TURNSTILE_SITE_KEY` is an auth config leaf; `TURNSTILE_SECRET_KEY` is a secret handle resolved through `@langwatch/secrets`. The channel tier derives `{ siteKey, secretKey } | null` from both, and null means no check. The page carries the site key only when the running module holds the check: the browser projection asks `AuthApi.offersSignUpChallenge()`, as it asks `offersPasskeys()`, so a site key without its secret shows no widget. That half-set deployment also logs a warning at boot.
4. **Refusal is a HandledError** with its own code; the browser shows the shared error presentation and resets the widget.
5. **The widget is a design-system component**, rendered once on the address step, absent when the public env carries no site key.

## Constants

| name           | value                                                                                                                                                    | purpose                                                                    |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| captcha header | `x-captcha-response`                                                                                                                                     | the plugin's own header name                                               |
| guarded path   | `/sign-up/address-link`                                                                                                                                  | the one entry in the plugin's `endpoints` and the synthetic request's path |
| settings       | `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`                                                                                                             | both set turns the check on                                                |
| refusal code   | `auth_sign_up_challenge_failed` (403)                                                                                                                    | missing or failed token                                                    |
| test keys      | `1x00000000000000000000AA` pass, `2x00000000000000000000AB` fail (secrets `1x0000000000000000000000000000000AA` / `2x0000000000000000000000000000000AA`) | Cloudflare public test keys for tests and proof                            |

## Invariants

| invariant                                                                   | how satisfied                           |
| --------------------------------------------------------------------------- | --------------------------------------- |
| no keys, no challenge                                                       | config null; spec scenario with no keys |
| a configured deployment refuses a missing, failed or replayed token         | specs plus the always-fail key          |
| Google, SSO, invitation, CLI device and signed-in passkey add are untouched | no plugin mount; scenarios assert it    |
| the secret never reaches the browser or `process.env` in module code        | secrets resolution only                 |

## Assumptions

| assumption                                                                       | what breaks if false                                |
| -------------------------------------------------------------------------------- | --------------------------------------------------- |
| every new-account path first spends a proof from `requestNewAccountVerification` | a door without the check; the spec walks both doors |
| `onRequest` keeps its signature across 1.7.x                                     | the check fails closed in the unit test             |

## Gates

| path                 | reversible?         | blast radius    | gate                                                                                                |
| -------------------- | ------------------- | --------------- | --------------------------------------------------------------------------------------------------- |
| the check on sign-up | yes, unset the keys | large (sign-up) | failing specs first, integration test with the always-fail key, haven proof with pass and fail keys |
| new config keys      | yes                 | small           | documented, optional                                                                                |

## Rejected alternatives

Hand-rolled siteverify; checks on register and the passkey ceremony; plugin mounted on better-auth routes; rate limits alone (a script moves to real mail providers).

## Consequences

Positive: one door, one widget, self-hosted unchanged. Negative: the synthetic `Request` leans on a plugin internal, guarded by a test. Neutral: GitHub, GitLab, Microsoft and generic OAuth sign-up are untouched like Google.

## Open questions

None blocking.

## Revisions

- v1 (2026-12-02, captain: Sergio Esteban): drafted after a two-lens challenge moved the check from `auth.register` to the address step.
- v2 (2026-12-02, captain: Sergio Esteban): the verifier sits in a channel rather than the service (vendor calls are channels); the page carries the site key on its own, and a site key without its secret warns at boot.
- v3 (2026-12-02, captain: Sergio Esteban): the page carries the site key only when `offersSignUpChallenge()` says the check runs, so the widget and the server check always agree; the boot warning stays.
