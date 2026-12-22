# ADR-268: Sign in with Claude is a social sign-in method mounted through genericOAuth

**Date:** 2026-12-20

**Status:** Accepted

> **Claude** joins the **social sign-in list** beside Google, GitHub, GitLab and Microsoft under the key
> `claude`, mounted on better-auth's **genericOAuth** from Anthropic's OIDC discovery, with identity
> read only from a **verified ID token** whose `email_verified` is `true`.

## Context

Anthropic opened "Sign in with Claude" (beta, December 2026): a login-only OpenID Connect provider.
Discovery is `https://identity.anthropic.com/users/.well-known/openid-configuration`; authorize and
token live on `auth.claude.com`. There is no userinfo endpoint, so the ID token is the only identity
source. PKCE S256 is required, `nonce` is honoured, every redirect carries `iss` (RFC 9207). A
confidential client authenticates with `client_secret_post`. The ID token is ES256 by default, lives
ten minutes, and its `sub` is pairwise per OAuth app. `email_verified` is `true` or absent, never
`false`. `access_denied` means "did not complete": Claude Enterprise users and apps still in testing
get it too. Until Anthropic approves an app, at most ten test users may sign in.

The repo already decides every social sign-in from one list, `findConfiguredSocialProviders` in
`enterprise/modules/sso/contract/src/sso-sign-in-providers.ts`. The rail
(`mounted-social-methods.rules.ts`), the claimed-domain guards (`isNativeSocialProvider`, read three
times in `http.better-auth-hooks.channel.ts`) and the mounts all read keys off it. Federation
(Okta, Auth0, generic `OIDC_*`) is a separate path: one named provider per
deployment. better-auth has no built-in Claude provider; its genericOAuth plugin, already mounted
through `http.resilient-generic-oauth.channel.ts`, verifies ID tokens against discovery's JWKS and
checks the nonce.

The map and its two challenge rounds live in the work ledger; this ADR records what they settled.

## Decision

1. **Claude is a social method, not federation.** `ConfiguredSocialProvider` gains
   `{ key: "claude" }` and `SOCIAL_PROVIDER_METHOD_IDS` gains `["claude", "claude"]`, so
   `isNativeSocialProvider("claude")` is true and every claimed-domain guard (bounce to the
   organization's connection, refuse at a legacy SSO domain, refuse on the sign-in path) covers it.
   Social and federated sign-in both sit behind ADR-027's licence gate, unchanged here.
   Rejects the `OIDC_*` federation slot: it holds one provider per deployment,
   and is reachable only by naming it in `AUTH_PROVIDER`.
2. **Mounted through genericOAuth from the same list.** `buildSocialProviders` skips `claude`; the
   genericOAuth configs gain it with the discovery URL, scopes `openid email profile`, PKCE,
   `requireIdTokenVerification: true`, `client_secret_post`, and the redirect pinned to
   `/api/auth/callback/claude`. A discovery outage leaves Claude unmounted and retried, never the
   process down. Rejects a hand-rolled OAuth client (the library already does PKCE, nonce, JWKS,
   `iss`), the client-assertion (workload identity) authentication Anthropic's samples use (a
   secret is what every other provider here takes, and what a self-hoster can register), and a
   public client.
3. **Only a verified address signs in.** An ID token whose `email_verified` is absent, or whose
   `email` is not plain ASCII, never creates an account and never links one. A returning sign-in is
   matched on the pairwise `sub` already linked, never on the address, so it goes through. Anthropic
   compares addresses by ASCII case only; refusing anything else keeps a look-alike address from
   matching an existing account, and refusing unverified addresses keeps an unverified Claude
   sign-up from holding an address its real owner later needs. A verified address links to an
   existing account through better-auth's implicit linking, which also needs that account's own
   address verified. An unverified address cannot be linked from settings either: better-auth links
   only an address the provider verified. Claude has no client-side token flow, so an ID token
   posted straight to `/sign-in/social` or `/link-social` is refused before better-auth reads it:
   that route would skip the callback's checks. Rejects a "log in once to prove it" flow: such a
   person signs in another way.
4. **The callback must carry `iss`.** better-auth compares `iss` only when present; Anthropic
   requires it present. A Claude callback without `iss` is refused before the code is exchanged.
5. **The account key is the pairwise `sub`.** Each OAuth app sees a different `sub`, so a deployment
   keeps one Claude OAuth app for life. Replacing it re-links each person by verified address only;
   the docs say so.
6. **No provider tokens kept, no new vocabulary in events.** Scopes leave out `offline_access`.
   Claude's identifier arrives in identity's `oidc` bucket, as every genericOAuth provider does, so
   no event payload enum widens and the previous release reads every fact this one writes. The
   staff read of sign-in methods (`userSignInMethodSchema`, output only) gains `claude`.
7. **The button is the rail's own (v4).** "Continue with Claude" with Claude's mark in Claude's
   colour, after Microsoft in the rail, drawn by the one method button Google and GitHub use: the
   mark pinned left, the label centred, the same light border. Settings has no Claude button:
   Claude is the last item of the one "Connect" menu, named "Claude" beside Claude's mark (v3).
8. **`access_denied` says "didn't complete".** The error screen never says "you declined"; it says
   the Claude sign-in didn't complete and offers the other methods, because Enterprise users and
   apps in testing get the same code.
9. **Recovery is no new mechanism.** A Claude-only account is no worse than a Google-only one. With
   Claude turned off (or refused by Anthropic), the router's existing fallback offers the instance's
   default methods; where the deployment issues passwords, a reset to the verified address creates
   one. A deployment with neither passwords nor another social method has no way back for a
   Claude-only person: that limit is the operator's, and the docs say so.
10. **Local and test runs reach Claude through idpsim.** `CLAUDE_SIGN_IN_BASE` swaps the discovery
    URL for `<base>/.well-known/openid-configuration` outside production (it replaces Claude's trust
    root, so production ignores it and logs a warning); haven's `+idp` overlay sets it, and idpsim
    (langwatch/langwatch#10804, which lands with this) serves Claude's discovery, ES256 JWKS,
    authorize (with `iss`), token (PKCE S256, `client_secret_post`), pairwise `sub`,
    `email_verified` true or absent, and `access_denied`.
11. **A release flag holds Claude back (v4).** The SYSTEM flag `release_sign_in_with_claude`
    decides whether a mounted Claude is offered. Off, the rail and the sign-up rail leave it out
    (auth's offered and held-back social methods feed identity's method policy), a deployment
    naming Claude as its own provider keeps federating with Claude left off its rail and never
    dialled as the sole connection (its other providers and password setting unchanged), the
    settings Connect menu leaves it out (it asks `user.getHeldBackSignInMethods`), and a start or link at `/sign-in/social` or `/link-social`
    is refused with `CLAUDE_SIGN_IN_UNAVAILABLE`. Every surface asks the server, which resolves it
    per request for the whole deployment with no person in view, so a rule naming people or
    organizations never matches (one matching everyone turns it on everywhere), and
    Ops > Feature Flags turns it on with no deploy. Off on LangWatch Cloud, on for
    self-hosted installs (`selfHostedDefaultValue`), which register their own app;
    `RELEASE_SIGN_IN_WITH_CLAUDE` overrides either. Turning it off where Claude is the only way
    in leaves break-glass alone: the operator limit every social provider shares.

## Constants

| Name                     | Value                                                                   | Purpose                                                                   |
| ------------------------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Provider key / method id | `claude`                                                                | rail id, better-auth provider id, Account `providerId`                    |
| `CLAUDE_CLIENT_ID`       | public config field                                                     | mounts Claude with the secret                                             |
| `CLAUDE_CLIENT_SECRET`   | secret handle                                                           | `client_secret_post` at the token endpoint                                |
| `CLAUDE_SIGN_IN_BASE`    | optional URL                                                            | dev and test only: discovery at `<base>/.well-known/openid-configuration` |
| Discovery                | `https://identity.anthropic.com/users/.well-known/openid-configuration` | every endpoint and the JWKS                                               |
| Issuer                   | `https://identity.anthropic.com/users`                                  | ID token `iss` and the callback `iss`                                     |
| Scopes                   | `openid email profile`                                                  | identity only                                                             |
| Redirect                 | `https://<host>/api/auth/callback/claude`                               | registered in Claude Console                                              |

## Invariants

| Invariant            | Meaning                                                                   | How it holds                                                                 |
| -------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| One list             | Every surface reads Claude off `findConfiguredSocialProviders`            | rail, Connect list, guards and mounts derive from it; unit tests per surface |
| Unset is invisible   | Without both id and secret nothing mounts and no button shows             | provider-list unit test; settings reads the mounted list                     |
| Verified only        | No account is created or linked from an unverified or non-ASCII address   | mapping unit test + idpsim proof                                             |
| Claimed domains hold | A Claude press at a proved domain is bounced or refused like Google       | native-social-at-a-claimed-domain scenarios with `claude`                    |
| `iss` present        | A callback without `iss` is refused                                       | hook unit test                                                               |
| Rollback-safe        | The previous release routes a Claude-holding account by its other methods | signin-routing unit test                                                     |
| Flag off is closed   | With `release_sign_in_with_claude` off no surface offers Claude, no start | offered-methods, hook and Connect-menu tests (v4)                            |

## Assumptions

| Assumption                                                              | What breaks if false                                                         |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Anthropic's discovery lists an issuer and `jwks_uri`                    | genericOAuth skips the provider (logged, retried); no sign-in, no unsafe one |
| `email_verified` stays `true`-or-absent                                 | a `false` value is handled the same as absent (refused)                      |
| better-auth keeps reading the ID token when no userinfo endpoint exists | Claude sign-in fails closed (no user info)                                   |
| Cloud keeps one Claude OAuth app                                        | every Claude account would need re-linking by address                        |

## Gates

| Path                                     | Reversible?          | Blast radius             | Gate                                                                         |
| ---------------------------------------- | -------------------- | ------------------------ | ---------------------------------------------------------------------------- |
| Mounting Claude (config keys set)        | yes: unset the keys  | large: a sign-in door    | automated: unit tests on the list, mapping, guards; idpsim proof on haven    |
| Account creation and linking from Claude | no: accounts persist | large: takeover if wrong | human review of the PR + verified-only unit tests + claimed-domain scenarios |
| Rolling back the release                 | yes                  | large                    | automated: rollback routing unit test                                        |
| Cloud keys and Console app (R3)          | yes                  | large                    | owner only; no agent sets cloud secrets                                      |

## Schema

None. Account rows carry `providerId = "claude"` in the existing table; no migration.

## Rejected alternatives

- Federation slot (`OIDC_*`): one per deployment, outside the claimed-domain guards, wrong door for a consumer identity.
- A new Claude module or plugin: the social list and genericOAuth already do the work.
- Client assertion (workload identity) authentication: nothing else here uses it; a secret serves.
- Admitting unverified addresses as new accounts: lets an unverified sign-up hold an address.
- Widening the identity provider vocabulary with `claude`: changes event payloads the previous
  release cannot read.
- Anthropic's own button styling for Claude on the rail (v1 to v3): it stood out from the rail's
  other providers; the owner chose one button for all of them (v4).
- Gating Claude through the public config projected at boot: an Ops switch would wait for a
  restart. Unmounting Claude while the flag is off: the same, and Claude-only accounts would lose
  their callback.
- A new recovery mechanism for Claude-only accounts: the router's fallback and password reset cover
  every deployment that has another method; the rest is documented as the operator's limit.
- Helm chart values for Claude: operators set env; the docs carry the keys. Revisit if asked.

## Consequences

- Positive: any Claude user can sign in or connect Claude wherever Google can; self-hosters turn it on
  with two keys; no schema change.
- Negative: a Claude user whose address Anthropic has not verified cannot use the button at all.
  Until Anthropic approves the app, only ten test users get through; everyone else sees "didn't
  complete". Linked Identity Terms ask for a privacy policy that covers sign-in data, shown before an
  account is created, and deletion within 30 days of an account closing: the owner confirms both
  for Cloud before turning the keys on.
- Neutral: Claude rides the genericOAuth plugin, so better-auth upgrades to that plugin touch it.
- Negative (v4): the rail no longer uses Anthropic's own Claude button. Anthropic's review of the
  Cloud app may ask for it; then decision 7 goes back to a Claude-only button.

## Open questions

- Anthropic approval of the Cloud app and its test users: owner, ledger row R3.
- Linked billing (model calls on a customer's Claude Console org): parked, ledger row R4.

## Revisions

- v1 (2026-12-20): drafted from the map after two challenge rounds. A security refuter put Claude
  in the native social set (decision 1); a missing-parts refuter added settings' Connect list
  source; a cross-vendor judge on lockout narrowed recovery to decision 9. Forks took the
  recommended option under the owner's standing rule ("build it": don't stop for picks).
  Captain: the product owner, by that rule.
- v2 (2026-12-20): review of langwatch/langwatch#10805. Decision 3 also refuses a Claude ID token
  posted to `/sign-in/social` or `/link-social`; decision 10 ignores `CLAUDE_SIGN_IN_BASE` in
  production; settings offers Claude only once it is mounted; decision 3 says a returning sign-in
  is matched on the linked `sub`. Captain: the product owner, by the standing rule.
- v3 (2026-12-21): settings' per-provider Connect buttons became one "Connect" menu in the Linked
  Accounts header (approved mock). Claude is a menu item with its own mark there, not Anthropic's
  button; decision 7 now covers the rail only. Captain: the product owner, who approved the mock.
- v4 (2026-12-21): Anthropic has not yet approved LangWatch Cloud's app, so every Cloud press
  landed on Anthropic's "Can't sign in" page. Decision 11 adds the release flag, off on Cloud;
  decision 7 draws Claude with the rail's one method button, as the owner asked, in place of
  Anthropic's own. Captain: the product owner.
