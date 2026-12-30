# ADR-002: The ChatGPT (Codex) sign-in is bound to the person who started it

**Status:** Accepted

**Behavioural contract:** [Codex account provider](../../../specs/model-providers/codex-account-provider.feature)

## Context

"Sign in with ChatGPT" uses OpenAI's device-code flow. LangWatch asks the issuer
for a code, a person approves it at OpenAI, and LangWatch polls until it can
exchange the approval for tokens. The flow was stateless: the code's identifiers
travelled to the browser and back, any approving OpenAI account's tokens were
stored in the project, and the poll was not metered.

## Decision

1. **One live code per project.** Starting a sign-in records
   `{ deviceAuthId, userCode, startedBy }` under the project in the module's
   Redis store, for `CODEX_SIGN_IN_TTL_MS` (10 minutes). Starting again replaces
   it. A poll is accepted only for the project's live code and only from the
   user who started it; anything else is `sign_in_expired`.
2. **The approver must be the starter.** After the exchange, the id token's
   email must equal the starter's LangWatch email (trimmed, case-insensitive)
   and the token must not say `email_verified: false`; otherwise the caller
   gets `account_mismatch` with no detail about the approving account. The
   LangWatch email must also be confirmed, unless the install has no email to
   confirm it with (ADR-220 decision 8); otherwise `email_unconfirmed`. On
   either refusal nothing is stored and the pending record is gone. The email
   and plan are returned only after the check.
   An in-app confirmation by the starter was rejected: it proves nothing about
   who approved at OpenAI.
3. **Metered per user and project.** Start and poll count fixed windows over
   `ModelProviderRateLimitRepository`, keyed by user and project; past the
   window the call is refused with `rate_limited` before OpenAI is asked.
4. **A newer sign-in is never overwritten by an older one.** A completion
   holds the project's completion claim in Redis (60 seconds, one holder) from
   before it asks the issuer until the provider is written; a poll that finds
   it held answers `pending` and the browser polls again. Right before the
   write the holder checks it still has the claim and otherwise writes nothing
   (`sign_in_expired`). Only the live code can be spent, so whatever completes
   after a write was started after it. What remains: a holder that stalls for
   longer than the claim between that check and its single write.
5. **No unchecked door.** `ModelProviderApi` exposes only
   `startCodexDeviceSignIn` and `completeCodexDeviceSignIn`; the raw poll is
   private to `CodexDeviceSignInService`.

## Consequences

A person whose ChatGPT email differs from their LangWatch email cannot connect
that ChatGPT account; they change one of the two emails first. The refusal says
so in plain words.
