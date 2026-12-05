# ADR-219: Every sign-up is screened in layers; a small model decides only the unclear ones, and an unsure verdict lets the person in and asks for review

**Date:** 2026-12-03

**Status:** Proposed

> One line: **one screening step** inside the sign-up policy runs on every door, cheap **rules first** and a
> **small decision model** only when the rules are unsure; a refusal always reads **"Sign-ups are closed for
> now."**, an **unsure** verdict lets the person in and posts an alert that an **established agent** settles
> with accept or switch-off, and every outcome is a **fact event with no personal data**.

## Context

- Accounts can be opened in bulk with random or numbered names, on throwaway domains as well as Gmail and
  GitHub, from rotating addresses that pass the Cloudflare challenge and Turnstile (ADR-211), and accounts with
  no organisation can be pooled into one. Blocking by address or browser signature does not hold and hits real
  users.
- The sign-up policy is the organization module's `SignUpPolicyService.checkSignUp`
  (`modules/organization/process/src/services/sign-up-policy.service.ts:60-101`); its input today is the email
  only. It is called **before** the account exists, and more than once per sign-up: the social and SSO doors in
  Better Auth's user-create hook (`modules/auth/process/src/channels/http/http.better-auth-hooks.channel.ts:82-133`);
  the passkey door twice (`http.passkey-sign-up.channel.ts:206` before the prompt, `:259` after verification),
  which then writes the user directly (`prisma.user.repository.ts:405`); the email door at the address step
  (`signup-verification.service.ts:158`), at enrolment (`sign-up-enrollment.service.ts:80`) and at credential
  registration (`credential-registration.service.ts:107`), which then writes the user directly (`user.app.ts:418`).
- Hard refusals exist (throwaway, reserved and runtime-banned domains, ADR-218). Invitations are checked
  **before** them (`sign-up-policy.service.ts:91-99`), on purpose: `specs/auth/sign-up-disposable-email.feature:44`
  and `specs/auth/sign-up-banned-domains.feature:51` admit an invited address on such a domain.
- Sign-ups are already posted to Slack by organization's announcement service
  (`modules/organization/process/src/services/signup-announcement.service.ts`, `SLACK_CHANNEL_SIGNUPS`).
- A model call needs a `projectId` (`modules/model-provider/contract/src/model-provider.ts:158-185`); none exists
  before sign-up. Model roles `FAST` and `JUDGE` exist (`modules/model-provider/contract/src/catalog/model-feature-registry.ts`).
- ADR-209 switches an account off in one step, and lets an operator's agent do it after a passkey approval. It
  already says an automatic abuse check must call that operation, not a copy.
- PR #10242 (ADR-210, open) refuses doors marked `spends`, `sendsToUrl` or `mintsCredential` until the email is
  confirmed: a door-level hold this ADR can reuse.
- The record (§9): reactions are subscribers, **no event carries personal data**.
- Owners' calls: refuse what looks like bulk abuse with a message that gives nothing
  away; Gmail and GitHub included; every refusal visible in #new-signups so a wrong refusal is noticed; keep the
  model cheap; never make a sign-up wait for a second opinion; no card step.

## Decision

1. **One screening per sign-up, owned by organization, beside `checkSignUp`.** `checkSignUp` stays the cheap,
   repeatable hard-rule check every call site already makes. A new `screenSignUp({ email, door, name?,
providerFacts? })` runs the score and the model, and is called **once, at the last check before each door
   writes the user**: the user-create hook (social, SSO), the passkey door after verification (`:259`), and
   credential registration on the email door (`:107`). It is idempotent per address for 30 minutes: a repeat
   returns the same `screeningId` and verdict with no second model call or event. Provider facts (GitHub account
   age, public repositories, followers; Google Workspace domain) are captured in the slot that keeps the email
   today (`http.oauth-profile-email.channel.ts:38-46`); the passkey door has no name, so `name` is optional.
   Rejected: screening inside `checkSignUp` (2 to 3 model calls and events per person, and a verdict that can
   change between the passkey prompt and its completion); a new module; a check in auth.
2. **Layers in a fixed order, each decision in one signal table.**
   1. Let-in list (an operator or the agent let this exact address in) → allow.
   2. Hard rules (throwaway, reserved, banned domains) → refuse, except for an invited address. Every invited
      sign-up runs the same layers, but a verdict that would refuse becomes `unsure` instead: the person gets
      in, the account is marked under review and the alert fires (v2, owner). Free organisations can invite
      one person. If abuse through invitations shows up, the owner hardens this to refuse by default.
   3. Score from one table of signals (id → weight): random-looking address, numbered suffix, look-alike burst,
      good signs (established GitHub account, company Google domain, invitation) as **negative weights, never a
      bypass**. Score ≥ refuse band → refuse; ≤ allow band → allow.
   4. Between the bands only: the **decision model** (role `FAST`) answers `allow`, `refuse` or `unsure`.
      Rejected: a model on every sign-up (cost, judges looks), rules only (brittle), let-in-then-check-later for
      everyone (an abuser gets an account first).
3. **Unsure never waits.** `unsure` lets the person in and marks the account **under review**; an alert goes to
   #new-signups, and the account is tinted in the sign-up list. Until settled, it is held from every door
   marked `spends`, `mintsCredential` or `sendsToUrl` (v3: saving a model provider is `sendsToUrl` only, and
   a saved provider credential makes our servers call out; webhooks, A2A targets and the image proxy are the same). The hold is
   a new check in auth's door that asks organization's review state by `userId` through a contract operation
   (`isUnderReview`), cached per request. It does not depend on PR #10242 (owner, v3): where a door lacks the
   `spends`, `sendsToUrl` or `mintsCredential` mark, this work adds the mark itself. **Existing accounts:** an account with no screening record is screened the first time it
   reaches one of those doors, with the same layers, so old, dormant free accounts are
   covered. An established agent (the owner's monitor agent) or an operator settles it: **accept** clears
   the mark; **refuse** switches the account off through ADR-209's operation, unchanged. Rejected: a bigger
   second model in line (makes people wait; owner's call).
4. **One refusal, no reason.** Every refusal, on every door, is the new reason `closed` with code
   `auth_sign_up_closed` and the copy "Sign-ups are closed for now." The email door's address step keeps only the cheap
   hard rules and always answers "check your inbox"; a refused address sees the closed screen only after
   opening the link, so an address cannot be tested for free. This rewrites the scenario that refuses a
   throwaway address before the link is sent (`specs/auth/sign-up-disposable-email.feature:87`). No email is sent on refusal or switch-off.
5. **Event-driven.** A new `signup_screening` pipeline in organization. The instant check appends
   `SignUpScreened { screeningId, door, decision, decidedBy, signalIds, underReview }`; `letIn`, `accept` and
   `refuse` are commands on the same aggregate. Email, name and caller address live in an organization-owned
   attempt store keyed by `screeningId`; subscribers read them at delivery. Subscribers (worker): the Slack card
   (through the existing announcement service), the Ops refused list projection, the look-alike counter
   projection that feeds the score. The link from a screening to the new user is written by the
   door that creates the user: `screenSignUp` returns the `screeningId`, the door passes it into the user write
   (all three doors), and organization records `screeningId → userId` in the same step (v3: auth's signed-up
   event never fires on the email door and carries no join key). Process managers: a 15-minute digest when refusals flood; a daily sweep that deletes attempt
   rows older than 90 days. Rejected: plain tables written by the service (the record wants events), personal
   data in events (§9).
6. **The model is called without a project through model-provider.** One new `ModelProviderApi` operation for
   platform features resolves a role at platform scope with the platform key; feature key `signup.screening`,
   role `FAST`. Structured output with the three-value enum only; the name and email go in as data with a length
   cap. Rejected: calling a provider from organization directly (bypasses model-provider's ownership).
7. **Watch first.** `SIGN_UP_SCREENING = off | watch | enforce`; cloud starts at `watch` (posts "would refuse" and
   "unsure", refuses nobody), self-hosted defaults to `off`. `enforce` waits for the let-in list and a week of
   watch data.

## Constants

| name                    | value                                                      | purpose                              |
| ----------------------- | ---------------------------------------------------------- | ------------------------------------ |
| refusal copy            | "Sign-ups are closed for now."                             | every door, every refusal            |
| refusal code            | `auth_sign_up_closed` (403)                                | one code, no reason given            |
| feature key             | `signup.screening` (role `FAST`)                           | the decision model                   |
| model answers           | `allow` · `refuse` · `unsure`                              | nothing else is accepted             |
| name/email cap to model | 200 characters each                                        | limits what a crafted name can carry |
| model calls per hour    | 600 (starting value, tuned from watch data), then `unsure` | spend bound; over it nobody waits    |
| digest                  | 1 Slack summary per 15 min above 10 refusals               | a flood does not bury real people    |
| attempt store retention | 90 days                                                    | personal data is not kept longer     |
| config                  | `SIGN_UP_SCREENING` off · watch · enforce                  | cloud `watch`, self-hosted `off`     |
| decision model switch   | `SIGN_UP_SCREENING_MODEL` off · watch · enforce            | cloud `watch`, self-hosted `off`     |
| decision model          | `anthropic/claude-haiku-5-5`, platform key, no retry       | the FAST role at platform scope      |
| decision model limit    | 2 seconds, then `unsure` (`model_timed_out`)               | nobody waits longer than this        |

## Invariants

| invariant                  | meaning                                                                       | how / test anchor                                                            |
| -------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| hard refusal is final      | no model answer, invitation or good sign turns a hard-rule refusal into allow | unit: model stub says allow, verdict stays refuse                            |
| same words everywhere      | email, Google, GitHub, passkey show the same closed screen                    | browser + spec scenario per door                                             |
| one screening per sign-up  | repeat calls within 30 minutes reuse the verdict                              | integration: a passkey and a password sign-up each make exactly 1 model call |
| nobody waits on review     | `unsure` returns allow in the same request                                    | unit: verdict `allow` with `underReview: true`                               |
| model down = unsure        | a failed or capped model call never refuses and never hangs                   | unit with failing stub and a timeout                                         |
| no personal data in events | `SignUpScreened` has ids and enums only                                       | schema test on the event                                                     |
| watch refuses nobody       | `watch` posts and records, returns allow                                      | config unit test                                                             |
| switch-off is ADR-209's    | refuse after review calls `AccountSuspensionApi.suspend`                      | integration with the suspension stub                                         |

## Assumptions

| assumption                                                                     | what breaks if false                                                      |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| The hook runs for every door that creates a user                               | a door that skips it skips the check; spec lists every door               |
| The caller address is trustworthy only for requests that came through the edge | address signals carry weight 0 until the origin accepts edge traffic only |
| A small model separates obvious random addresses well enough                   | watch data shows it; if not, the model is dropped and rules stay          |
| ADR-209's `AccountSuspensionApi` stays the one switch-off                      | it is on main and Accepted; a second path would split the audit           |

## Gates

| path                               | reversible?       | blast radius     | gate                                                               |
| ---------------------------------- | ----------------- | ---------------- | ------------------------------------------------------------------ |
| screening in `checkSignUp` (watch) | yes (config off)  | every sign-up    | unit + integration tests, spec per door, watch mode by default     |
| moving `enforce` on                | yes               | every sign-up    | human: owner flips it after a week of watch data in #new-signups   |
| invitation narrowing               | yes               | invited sign-ups | the two invitation scenarios rewritten and passing; owner confirms |
| address step never refuses         | yes               | email sign-ups   | rewritten spec at `sign-up-disposable-email.feature:87` passing    |
| new model-provider operation       | yes               | platform spend   | hourly cap test; feature-key registry test                         |
| attempt store + sweep              | no (deletes data) | personal data    | sweep tested on a fixed clock; ships with its spec                 |
| refuse-after-review (switch-off)   | yes (unsuspend)   | one account      | ADR-209's passkey approval, unchanged                              |

## Schema

Postgres, organization-owned, expand only (no drop, no foreign key):

```prisma
model SignUpAttempt {           // one screening, its personal details and verdict; swept after 90 days
  screeningId String   @id
  email       String            // trimmed, lowercased
  name        String?
  door        String            // social | passkey | email
  decision    String            // allow | refuse | unsure (recorded, refused or not)
  decidedBy   String            // let_in | hard_rule | score | model
  signalIds   String[]
  underReview Boolean  @default(false)
  userId      String?           // the account the door wrote; the screening-to-user link (v3)
  createdAt   DateTime @default(now())
  @@index([email, createdAt])   // the 30-minute reuse
  @@index([userId])
  @@index([createdAt])          // the sweep
}
```

```prisma
model SignUpReview {            // v6: whether one account waits on review; ids only, never swept
  userId      String    @id
  screeningId String              // the screening that decided it, at sign-up or first gated door
  decision    String              // that screening's verdict, so Ops can tag a swept hold
  underReview Boolean
  settledAt   DateTime?           // when it was accepted
  createdAt   DateTime  @default(now())
}
```

The caller address is not stored yet (follow-up). The verdict sits beside the personal details so the
30-minute reuse answers without a second model call.

Projections (Postgres): `SignUpRefusal` (Ops list) and `SignUpLetIn` (exact-email allow list), each rebuilt from
`signup_screening` events.

## Rejected alternatives

- Model on every sign-up: pays for every visitor and refuses real people on looks.
- Rules only: an abuser learns them; odd real names are refused with no way to tell.
- Account first, check later for everyone: an abuser holds an account while the check runs.
- Bigger model behind the small one: makes people wait (owner).
- Card check before credits and keys: owner dropped it.
- Blocking by browser signature: a real product client sends the same one.

## Consequences

- Positive: one place decides for every door; most sign-ups never reach a model; real people refused by
  mistake are visible and let in by one action; nothing personal stays in the event log.
- Negative: a patient abuser with bought, ordinary-looking accounts scores as a real person and gets in; with
  no card step, only review, the organisation check and the free-credit limits stand between them and credits.
- Neutral: Slack gets more posts during a wave of bulk sign-ups; the digest bounds it.

## Open questions

- Exact model behind `FAST` for this feature: chosen from watch data (builder).

## Revisions

- v1 (2026-12-03, captain: Sergio Cardenas): layers with a small model only when unsure; unsure lets in and goes
  to review by an established agent; no bigger second model; no card step; event-driven with no personal data
  in events; refusals in #new-signups with the "closed for now" wording from the owners' call. Three refuters and a judge
  attacked the design first; their invitation, bought
  account, flood and free-testing cases are folded in above. A code red-team of this draft found that passkey and
  password sign-ups never reach the user-create hook and call the policy 2 to 3 times; screening moved beside
  `checkSignUp`, once per sign-up. It also found the two specs that admit invited throwaway addresses; the
  narrowing is now an owner question. Dissent kept: the judge's view that no sign-up
  check stops a patient abuser without a value gate.
- v2 (2026-12-04, captain: Sergio Cardenas): the three owner questions settled. (1) Invited sign-ups go through the
  same pipeline but are never refused on the spot: a refuse verdict becomes under review with an alert, so the
  wiring exists and the owner can harden it to refuse by default if invitation abuse shows up. Free organisations
  can invite one person.
  (2) An account under review is held from doors marked `spends` and `mintsCredential` until settled, reusing
  PR #10242's hold. (3) No card step and no free-credit cap: suspicious accounts are tinted in the sign-up list
  and posted to Slack for review. Trigger: a free account's saved provider credential can reach server-side value.
- v3 (2026-12-04, captain: Sergio Cardenas, "assess architecture decisions and move on"): two refuters attacked
  v2 (security, architecture). Not judged by another vendor (no judge configured on this machine). Both found
  real gaps, all folded in: (1) the hold missed `sendsToUrl` doors, including saving a model provider; (2) accounts that existed before screening were never screened, so they are
  now screened at their first gated door; (3) the screening-to-user link relied on auth's signed-up event, which
  the email door never emits and which has no join key, so the creating door now writes the link; (4) PR
  #10242's hold checks email confirmation, not review state, so the review hold is its own door check through
  an organization contract operation. Also removed a wrong citation (the record has no one-pipeline-per-module
  rule). Open follow-up, not attacked: chaining one invite per free organisation across many free organisations.
- v4 (2026-12-04, slice 2, builder's defaults): the repo has no Slack interaction endpoint and the
  sign-ups post goes through an incoming webhook, so the card's **Accept** and **Switch off** are links:
  Accept to the Ops users page (`/ops/users?q=<userId>&review=accept`, confirmed in a dialog), Switch off
  to ADR-209's suspensions page (`/ops/suspensions?suspend=<userId>`), passkey unchanged. Every screening
  is posted (green allow, amber unsure, red refuse) as one coloured attachment through the existing
  announcement service, by a worker subscriber on `SignUpScreened` that waits 15 seconds so the door's
  account link exists. Two facts join the aggregate, ids only: `SignUpScreeningAccepted { screeningId,
userId, operatorId }` and `SignUpScreeningSwitchedOff { screeningId, userId }`, the second from a peer
  subscriber on user's deactivated fact (a suspension deactivates). Two `OrganizationApi` operations serve
  the Ops users list: `findSignUpReviews` (verdict tag, under review) and `acceptSignUpReview`, behind
  `ops:manage`. `SignUpAttempt` gains `announcement` (`card`, `held`, `digest`) and `review` (`accepted`,
  `switched_off`); a refusal past 10 in its own 15 minutes is held for the 15-minute digest. Any
  deactivation of an account under review counts as switched off, a suspension or a plain Ops edit: both
  are staff turning it off. The card names the address and person as the sign-ups post already did; Slack
  keeps that copy under the workspace's own retention, which the 90-day sweep and erasure do not reach.
- v5 (2026-12-04, builder, slice 4): the decision model ships. model-provider gains
  `generatePlatformStructured` over a platform feature list (`signup.screening`, role `FAST`, 600 calls an
  hour, counted in Redis across replicas) that runs on the platform's own key through the execution proxy
  and is never shown in a customer's Default models. organization reaches it through a channel bound to
  `ModelProviderApi`, not a peer, since model-provider depends on organization. `SIGN_UP_SCREENING_MODEL`
  switches it: `watch` asks and records the answer while the address stays `unsure`; `enforce` lets the
  answer decide; an invited refuse still becomes `unsure`. The fact gains `modelAnswer` and `modelReason`
  (enums: five answer reasons and `model_timed_out`, `model_failed`, `model_capped`, `model_unavailable`).
- v6 (2026-12-04, builder, slice 3: the review hold): (1) the hold applies only with
  `SIGN_UP_SCREENING=enforce`, since watch refuses nobody; watch still screens an unscreened account
  at its first gated door so the watch data covers old accounts. (2) The hold lives in its own
  ids-only `SignUpReview` row per account, beside the attempt's review mark, because the 90-day sweep
  deletes attempts and an accepted account would otherwise be screened and held again. (3) An existing
  account is screened on a new door value `existing`; a refuse verdict there, or a refused sign-up
  that still got in, waits on review instead of being refused. (4) v4's Accept also settles the
  `SignUpReview` row, and a hold whose attempt was swept still gets its `SignUpScreeningAccepted`
  fact. (5) A failed review read holds nobody, as a failed screening refuses nobody. (6) The tRPC door
  gains the `spends` and `sendsToUrl` marks REST already had, spelled as PR #10242 spells them.
  (7) An existing account in an organization on a paid plan is screened for the record but never
  held: the hold is for free accounts. (8) A settled or never-waiting review never reopens, so each
  process remembers those accounts (bounded) and stops reading their row. (9) Existing accounts are
  posted to #new-signups only when held, titled "Existing account under review". (10) Where an
  account has a hold, the Ops list reads "under review" from it, and lists a hold whose attempt
  was swept, so a refused sign-up that got in and a 90-day-old hold can both be accepted.
  (11) The paid-plan check of (7) runs once, at the account's first screening, before the attempt
  and its fact are stored, so all three agree; an account held as unsure that later joins a paying
  organization stays held until Ops accepts it. (12) An existing account's first gated request
  waits on its screening (store writes, plan reads and, with the decision model on, up to its 2 s
  timeout); concurrent first requests share one screening per process. Admitting while screening
  in the background was rejected: the first request is the one a bulk abuser would race.
  (13) Every REST route and tRPC procedure that calls a model or mints a key carries its mark,
  the REST twins of marked tRPC procedures included.
