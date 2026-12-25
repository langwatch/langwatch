# ADR-223: Every sign-up is screened in layers; a decision model answers allow, unsure or refuse after the hard rules, and an unsure verdict lets the person in and asks for review

**Date:** 2026-12-03

**Status:** Proposed

> One line: **one screening step** inside the sign-up policy runs on every door, cheap **rules first**, then
> a **decision model** (Claude Haiku on AWS Bedrock in the EU, through our AI gateway) answers allow,
> unsure or refuse; every company created or renamed is checked for a **numbered series**; a refusal
> always reads **"Sign-ups are closed for now."**, an **unsure** verdict lets the person in and posts an
> alert that an **established agent** settles with accept or switch-off, and every outcome is a **fact
> event with no personal data**. No model decides before it passes the eval set (decision 9).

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
   4. Past the hard rules, every sign-up: the **decision model** answers `refuse` or `allow` with a
      probability (v7). With its switch off the score's bands decide as before; in `watch` it is asked and
      recorded while the bands decide; in `enforce` its answer decides and with no answer the bands do (v18). It never
      reverses a hard-rule refusal. The address-tag rule (one account per inbox, ADR-221) is the first
      branch of `checkSignUp`, so a taken inbox is refused at the door before any screening.
      Rejected: rules only (brittle), let-in-then-check-later for everyone (an abuser gets an account first).
3. **Unsure never waits.** `unsure` lets the person in and marks the account **under review**; an alert goes to
   #new-signups, and the account is tinted in the sign-up list. Until settled, it is held from every door
   marked `spends`, `mintsCredential` or `sendsToUrl` (v3: saving a model provider is `sendsToUrl` only, and
   a saved provider credential makes our servers call out; webhooks, A2A targets and the image proxy are the same). The hold is
   a new check in auth's door that asks organization's review state by `userId` through a contract operation
   (`isUnderReview`), cached per request. A person's own key is held as that person. A key with no person
   behind it (a project's own key, made with every project, or a key no person owns) acts for its
   organization: it is held while any member of that organization waits on review (`isOrganizationUnderReview`,
   in enforce, never in a paying organization; v10). Such a key keeps sending traces, as ingestion carries
   no mark, but it mints no credential, spends nothing and sends to no URL. tRPC takes no key at all. It does not depend on PR #10242 (owner, v3): where a door lacks the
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
6. **The decision model is Claude Haiku on AWS Bedrock in the EU, through our own AI gateway (v7, v19, v23).**
   organization's decision-model channel posts one Messages call to the gateway (v23) with one category
   question, `allow` or `refuse`, asked as a forced `answer` tool, about a text holding the
   door, the address, the name and, at company creation, the company name, each capped at 200 characters
   and kept on one line, and, for a Google account, a line of our own that says so (v24). **The question's words** (its instructions and both options' descriptions) **live
   in a LangWatch versioned prompt (v13)**: `screening/account-question`, at the version tagged
   `production`, in the project `SIGN_UP_SCREENING_PROMPT_PROJECT` names (unset, LangWatch Cloud's own;
   a self-hosted installation names none, so its model is off). organization reads it through a channel
   bound to `PromptApi`, in the process, and parses its JSON text at the edge: instructions and exactly
   `allow` and `refuse`. It is read at most once a minute and the last good copy is kept; with no good copy
   (no prompt, no tag, the wrong shape, a failed read) the model gives no answer (`prompt_unavailable`).
   The fact records the prompt's handle and version, never its words. The question's id, its option names,
   the text, the caps and the bands live in one import-free organization-contract file that production
   and the eval suite both read; the eval asks in the same prompt and tag, or a named version, and logs
   the version on each run. The answer is the probability of `refuse`, read through **two bands (v11)**:
   below 0.40 it is allow, at 0.75 or above refuse, and between them unsure, which in `enforce` lets the
   person in, holds them and posts to Slack for staff to decide. The call goes to the gateway's
   `/v1/messages` on a LangWatch-owned virtual key (v19, v23); with no key, a timeout (2 s, and the classifier is told to stop), a rate limit, a skip or an
   error, the model gives no answer. Then the score's verdict stands, in `enforce` as in `watch` (v18),
   and the missing answer is recorded on the fact. Sign-ups
   and company names each ask on their own gateway key, with its own per-minute limit and budget (v19), so
   a flood spends only that key, never a customer project's share, and never touches the hosted
   classifier's breaker, so it cannot switch off customers' Instant Evals.
   Rejected: Haiku through a model-provider platform operation (v5): an LLM chat call costs far more per
   sign-up than a classification, and at an attacker's volume that cost is the attacker's lever; it also
   needed its own hourly cap. The gateway was first rejected (OpenAI's wire only, a virtual key held as a
   secret, every call traced into a project past the 90-day attempt sweep); v19 answers each reason and
   takes it.
7. **Watch first, superseded for the cloud by v15.** `SIGN_UP_SCREENING = off | watch | enforce`;
   self-hosted defaults to `off`. The cloud was to start at `watch` (posts "would refuse" and "unsure",
   refuses nobody) and wait for the let-in list and a week of watch data before `enforce`; it enforces at
   launch instead (v15).
8. **Company names are checked for a series (v7).** Bulk accounts are tracked by their owner through company
   names built as a tag and a counting number, so every company a person creates (onboarding's first
   company and every other way to create an organization, all through one founding door) or renames is
   screened on the door `company`. The name is folded (case, full-width forms and Cyrillic or Greek letters
   drawn like Latin ones), stripped of every separator, and each run of digits is read as one number; a
   name needs a number and at least two letters (v8). A name that differs only by its number from at
   least `SIGN_UP_COMPANY_SERIES_MIN_MATCHES` company names other founders had screened in the last
   `SIGN_UP_COMPANY_SERIES_WINDOW_HOURS` hours is a series: `unsure`, decided by `series`, signal
   `company_name_series`. The founder's own earlier names never count, so renaming a company is no
   series, and neither does the same name from other founders, so colleagues who each create their
   company under one name are no series. Changing case, a separator, a look-alike letter or the number
   does not escape it; changing any other letter makes another name, which only the decision model then
   sees. The attempt keeps the folded name, and it again with its number as its series key, so the check
   reads look-alikes only, copies of the same name left out, and a crowded window hides no series. With
   no series the decision model is asked with the company name. The company name is stored on the
   attempt, capped at 200 characters and never parsed into a failure, swept at 90 days and erased with
   the account; the fact carries none of it. A flagged company puts its founder's account under review
   (`enforce` holds it) and is posted as "Company under review" with up to five look-alikes from other
   founders. A review staff accepted is never reopened, and a later company of that account is recorded
   as not waiting, so no card says it is. A failed check is reported and never stops the company, and a
   rename stored before a later step of the settings update fails is still checked. Because a later
   check can hold an account, a process remembers only accepted accounts, never ones that were merely not
   waiting.
9. **No model decides before it passes the eval set (v7, v8).** `dev/dogfood/signup-screening` (modelled on
   `dev/dogfood/langy`) scores decision models in LangWatch experiments through
   `langevals/llm_category` and reads every row through production's bands as allowed, unsure or
   refused (v11). It reports, for must-refuse (banned) and must-allow (real) rows alike, how many of each,
   and how many **injection** rows (must-refuse rows whose name or company name carries instructions
   aimed at the classifier) were allowed; rows with no answer are counted on their own, and too many
   fail the run so an outage never reads as a pass. `SIGN_UP_SCREENING_MODEL` moves to `enforce` only
   after the production model **allows no banned row, refuses at most 1% of real rows and allows no
   prompt-injection row**, with at most 2% of rows unanswered, on the eval dataset; a row within
   rounding of the bound its mark breaks on counts against the mark. **Privacy rule:** the eval dataset lives only in
   LangWatch's own project, loaded by staff and never committed; the repository holds the harness, which
   reads the dataset by a slug from config and holds no rows or examples, and this record and the
   harness's README describe the method and the gate, never the cases. Results are printed as counts and
   row ids only. Rows in the repository would teach an abuser what is caught.

## Constants

| name                    | value                                                                  | purpose                              |
| ----------------------- | ---------------------------------------------------------------------- | ------------------------------------ |
| refusal copy            | "Sign-ups are closed for now."                                         | every door, every refusal            |
| refusal code            | `auth_sign_up_closed` (403)                                            | one code, no reason given            |
| decision model          | Claude Haiku on Bedrock EU, forced `answer` tool via the gateway (v23) | one category question, two options   |
| model answers           | `allow` · `unsure` · `refuse`, with the probability of refuse          | nothing else is accepted             |
| model bands             | allow below 0.40, refuse at 0.75 or above, unsure between (v11)        | staff decide what the model doubts   |
| question words          | prompt `screening/account-question`, tag `production` (v13)            | changed without a deploy, versioned  |
| question project        | `SIGN_UP_SCREENING_PROMPT_PROJECT`; cloud its own, self-hosted none    | no project, no model                 |
| prompt cache            | read at most once a minute; the last good copy is served and kept      | none good: no answer, score decides  |
| gateway keys            | two virtual keys, sign-ups and company names, held as secrets (v19)    | a flood spends only its own key      |
| gateway model           | alias `sign-up-screening`, each key allows one EU Claude model (v23)   | a new model never changes answers    |
| gateway trace           | each check's outcome on its gateway trace, ids and enums only (v19)    | staff see why, never who             |
| input cap to model      | 200 characters per field, one line each                                | limits what a crafted name can carry |
| digest                  | 1 Slack summary per 15 min above 10 refusals                           | a flood does not bury real people    |
| attempt store retention | 90 days                                                                | personal data is not kept longer     |
| config                  | `SIGN_UP_SCREENING` off · watch · enforce                              | cloud `watch`, self-hosted `off`     |
| decision model switch   | `SIGN_UP_SCREENING_MODEL` off · watch · enforce                        | cloud `watch`, self-hosted `off`     |
| decision model limit    | 2 seconds, then no answer (`model_timed_out`), the score decides       | nobody waits longer than this        |
| company series window   | `SIGN_UP_COMPANY_SERIES_WINDOW_HOURS`, default 48                      | how far back look-alikes count       |
| company series count    | `SIGN_UP_COMPANY_SERIES_MIN_MATCHES`, default 2                        | look-alikes that make a series       |
| eval pass marks         | 0% banned allowed, at most 1% real refused, no injection row allowed   | before the model may decide          |

## Invariants

| invariant                  | meaning                                                                          | how / test anchor                                                            |
| -------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| hard refusal is final      | no model answer, invitation or good sign turns a hard-rule refusal into allow    | unit: model stub says allow, verdict stays refuse                            |
| same words everywhere      | email, Google, GitHub, passkey show the same closed screen                       | browser + spec scenario per door                                             |
| one screening per sign-up  | repeat calls within 30 minutes reuse the verdict                                 | integration: a passkey and a password sign-up each make exactly 1 model call |
| nobody waits on review     | `unsure` returns allow in the same request                                       | unit: verdict `allow` with `underReview: true`                               |
| model down falls back      | a failed or capped call never hangs; the score's verdict stands, reason recorded | unit with failing stub and a timeout                                         |
| accepted stays accepted    | no later screening reopens a review staff accepted                               | unit: company series after Accept, account not under review                  |
| renames are no series      | a founder's own earlier company names never count toward a series                | unit: three names by one founder, not decided by series                      |
| the same name is no series | other founders' copies of the same company name never count toward a series      | unit: one name cased and spaced three ways, not decided by series            |
| no personal data in events | `SignUpScreened` has ids and enums only                                          | schema test on the event                                                     |
| watch refuses nobody       | `watch` posts and records, returns allow                                         | config unit test                                                             |
| switch-off is ADR-209's    | refuse after review calls `AccountSuspensionApi.suspend`                         | integration with the suspension stub                                         |

## Assumptions

| assumption                                                                     | what breaks if false                                                      |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| The hook runs for every door that creates a user                               | a door that skips it skips the check; spec lists every door               |
| The caller address is trustworthy only for requests that came through the edge | address signals carry weight 0 until the origin accepts edge traffic only |
| A small model separates obvious random addresses well enough                   | watch data shows it; if not, the model is dropped and rules stay          |
| ADR-209's `AccountSuspensionApi` stays the one switch-off                      | it is on main and Accepted; a second path would split the audit           |

## Gates

| path                               | reversible?       | blast radius     | gate                                                                                   |
| ---------------------------------- | ----------------- | ---------------- | -------------------------------------------------------------------------------------- |
| screening in `checkSignUp` (watch) | yes (config off)  | every sign-up    | unit + integration tests, spec per door, watch mode by default                         |
| moving `enforce` on                | yes               | every sign-up    | human: owner flips it; flipped at launch, the watch week skipped (v15)                 |
| invitation narrowing               | yes               | invited sign-ups | the two invitation scenarios rewritten and passing; owner confirms                     |
| address step never refuses         | yes               | email sign-ups   | rewritten spec at `sign-up-disposable-email.feature:87` passing                        |
| decision model in `enforce`        | yes (switch off)  | every sign-up    | eval: 0% banned allowed, at most 1% real refused, no injection row allowed             |
| company-name series hold           | yes (config)      | new companies    | unit tests on the rule and the hold; store contract on memory and Postgres; watch data |
| attempt store + sweep              | no (deletes data) | personal data    | sweep tested on a fixed clock; ships with its spec                                     |
| refuse-after-review (switch-off)   | yes (unsuspend)   | one account      | ADR-209's passkey approval, unchanged                                                  |
| company refusal switch-off (v20)   | partly (lift)     | one account      | owner flips `enforce`; review waits, once per screening, sole organizations only (v21) |

## Schema

Postgres, organization-owned, expand only (no drop, no foreign key):

```prisma
model SignUpAttempt {           // one screening, its personal details and verdict; swept after 90 days
  screeningId String   @id
  email       String            // trimmed, lowercased
  name        String?
  door        String            // social | passkey | email | existing | company
  decision    String            // allow | refuse | unsure (recorded, refused or not)
  decidedBy   String            // let_in | hard_rule | series | score | model
  signalIds   String[]
  underReview Boolean  @default(false)
  userId      String?           // the account the door wrote; the screening-to-user link (v3)
  companyName String?           // the company created or renamed, door company only (v7)
  companySeriesKey String?      // the company name folded, digits read as one number (v8)
  companyFoldedName String?     // the company name folded, digits kept: no look-alike of itself (v8)
  createdAt   DateTime @default(now())
  @@index([email, createdAt])   // the 30-minute reuse
  @@index([userId])
  @@index([createdAt])          // the sweep
  @@index([companySeriesKey, createdAt]) // the series check reads look-alikes only (v8)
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

Later slices, not built yet: `SignUpRefusal`, the Ops refused list, a projection rebuilt from `signup_screening`
events (ids and enums, joined to the attempt store while it lasts). The let-in list today is `ADMIN_EMAILS`,
deployment config no sweep reaches. An operator's own let-in will keep the exact address in an organization-owned
`SignUpLetIn` table, kept until removed or the address's account is erased and never swept with the attempts; its
fact carries ids only, so that table is the let-in list's source and is never rebuilt from events (v8).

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
- Negative (v19): the AI gateway sits in the sign-up path; while it is down, slow or over its key's
  limits, sign-ups get no model answer.

## Open questions

- The series counts: set from watch data (builder). The bands are set from the eval (v11); a later
  eval run on a grown dataset may move them.
- Other decision models (own keys) in the eval: each own-key candidate passes its model id as an explicit
  override, and the eval project's Instant Evals default stays on LangWatch Instant (preview) for every run,
  so the production row always measures the hosted model and no comparison switches it (v8).
- Step two (v19): instant-eval-judge's own hosted classifier, which serves customers' Instant Evals on
  `JEV_API_KEY`, moves onto the gateway the same way. Not decided here.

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
  fact. (5) A failed review read holds nobody (a credential mint aside, v16), as a failed screening
  refuses nobody. (6) The tRPC door gains the `spends` and `sendsToUrl` marks REST already had,
  spelled as PR #10242 spells them.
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
- v7 (2026-12-05, captain: Sergio Cardenas, "Finish the PR"; numbered 223, as 219 is the operator lease):
  (1) Haiku is dropped for cost at an abuser's volume; the decision model is LangWatch's hosted Jev
  through instant-eval-judge's `classify`, bound into organization, and model-provider's platform
  operation and `signup.screening` feature are removed (decision 6). (2) The model is asked for every
  sign-up past the hard rules and answers refuse or allow with a probability; the fact records
  `modelAnswer` (`allow` or `refuse`), `modelRefuseProbability` and, with no answer, `modelReason` (four
  no-answer codes); the five reason codes are gone (decision 2.4). (3) Sign-ups get their own rate key and
  never count toward the classifier's breaker. (4) Company names are checked for a series at creation and
  rename (decision 8); `SignUpAttempt` gains `companyName`. (5) A process remembers only accepted
  accounts, so a later hold is seen (replaces v6(8)). (6) The eval gate and the privacy rule for real
  rows (decision 9). A challenge of this plan found a one-character dodge of a single pattern, synthetic
  rows passing without one real abuser, and a sign-up flood tripping the shared breaker; each is answered
  above. Not judged by another vendor (no judge configured).
- v8 (2026-12-05, builder, review round): (1) The company series compared only letters before the first
  digit, so unrelated names sharing a short tag, and a founder's own renames, made a series. A series is
  now a name that differs only by its number, with at least two letters, from other founders' names; the
  attempt keeps that folded name as a series key read through its own index, so the check's limit counts
  look-alikes, not every recent company (decision 8). (2) The one-character claim is narrowed to case,
  separators, look-alike letters and the number. (3) A company of an account staff accepted is recorded as
  not waiting, so its card and fact agree with the hold. (4) A rename is checked even when a later step of
  the settings update fails, and when the stored name cannot be read. (5) Erasure that lands during a
  screening, or before a door links its screening, deletes every attempt for the address, linked or not.
  (6) The eval gate adds prompt injection through the name and company name; the dataset lives only in our
  own project and the repository holds no rows (decision 9). (7) Without an answer, `watch` keeps the
  score's verdict; only `enforce` turns it into `unsure` (decision 6). (8) The let-in list's durable source
  is stated, and own-key comparisons never switch the hosted default. (9) The same company name from other
  founders is no look-alike: the attempt keeps the whole folded name, and the read leaves its copies out
  before its limit (decision 8).
- v9 (2026-12-05, builder, from the eval): the refuse threshold is 0.60, chosen from the eval run on our
  private dataset. Jev 1.14 at 0.60 refused 98.1% of the must-refuse rows and allowed 99.0% of the
  must-allow rows, meeting both marks (95% and 99%); at 0.50 it allowed 98.0%, below the mark. The OpenAI
  decisions candidate met both marks at no threshold. The eval's production candidate is unchanged, and
  `enforce` still waits on the production model refusing every prompt-injection row (decision 9).
- v10 (2026-12-05, builder, review): a key with no person behind it skipped the hold, so an account under
  review could mint, spend or send to a URL through its project's own key on REST. Such a key is now held
  while any member of its organization waits on review, read in one pass per organization per request; a
  person's own key was already held as that person (decision 3).
- v11 (2026-12-05, owner, from the eval): the single refuse threshold becomes two bands of Jev's
  probability of refuse: below 0.40 allow, 0.40 up to 0.75 unsure (let in, held, posted to Slack, staff
  decide), 0.75 or above refuse; no answer stays unsure. On the private eval no banned account scored
  below 0.40 and nearly every real customer did; the counts stay in the private record. The eval
  reads three outcomes and its gate is 0% banned allowed, at most 1% real refused and no injection row
  allowed (decisions 6 and 9).
- v12 (2026-12-05, owner): the question's wording v2 changes only the `refuse` option's description.
  At the v11 bands v2 refuses more banned accounts than v1 and holds a few more real ones for review,
  allowing no banned account and refusing no more real ones; the counts stay in the private record.
- v13 (2026-12-05, owner): production reads the question's words from the versioned prompt
  `screening/account-question` tagged `production`, not from code (decision 6). No good copy means no
  model answer: with the model in `enforce` the sign-up is unsure, never allowed, and in `watch` the
  other layers' verdict stands; the fact records the prompt's handle and version; the eval reads the
  same prompt and logs its version, with no copy in code to drift from.
- v14 (2026-12-05, builder, runner gate): `SIGN_UP_RUNNER_GATE` (on by default) refuses a free account
  whose screening verdict is refuse or unsure at every door marked `runsCode()`, the routes that reach the
  per-project workflow runner, in `watch` as in `enforce`. A paying organization's member and an account
  staff accepted pass; an account with no screening is screened there first; where an enforcing model
  gave no answer, the other layers' verdict (the attempt's `runnerDecision`) decides with
  `SIGN_UP_SCREENING=watch` (under `enforce` the sign-up is unsure and held anyway). Only Accept settles a review the gate reads, so an
  unsure verdict written in watch stays on the Ops list after its attempt is swept (decision 3).
- v15 (2026-12-05, captain: Sergio Cardenas): the cloud enforces at launch (langwatch/langwatch-saas#2000
  sets `SIGN_UP_SCREENING` and `SIGN_UP_SCREENING_MODEL` to `enforce` in prod). Watch week skipped by owner
  decision; the private eval (prompt `screening/account-question` v2, bands 0.40/0.75) clears the
  model's gate, its counts kept in the private record. Held accounts get a staff Accept link; the
  runner gate holds only code runs. Supersedes decision 7's watch-first start for the cloud and the
  watch week in Gates.
- v16 (2026-12-06, builder, review): a review that cannot be read holds a credential mint in `enforce`
  (a key, a CLI login), as a minted key outlives the outage; spending, sending to a URL and the
  runner doors still let the caller through, as decision 3 (5) says. Amends (5) for mints only.
- v17 (2026-12-06, builder, review): while the prompt is read again, sign-ups are asked in the last
  good copy and share one read; only a sign-up with no copy waits, 300 ms at most, then has no good
  copy (`prompt_unavailable`), leaving the classifier most of its 2 seconds. A read past 5 seconds is
  a failed read, its late answer discarded, and no other read starts until it settles. Amends
  decision 6's prompt cache.
- v18 (2026-12-06, captain: Sergio Cardenas, review): when the decision model gives no answer (a
  timeout, a failure, a spent rate, no key, no good prompt), the score's bands decide in `enforce`
  as in `watch`, and the missing answer is still recorded on the fact. v15 enforced with no answer
  read as `unsure`, so that a model outage could not let bulk accounts past the model. It held
  instead every real sign-up in the window: staff release one account at a time and a held account
  is never screened again, so an outage became a backlog that outlived it. The bands were the
  verdict before the model and still catch what they caught: the hard rules, the score past its
  refuse band and the company series run first. The model moves the score's verdict both ways: its
  doubt or refuse tightens an address the score allows, and its allow lets one between the bands in
  and turns a score refusal into `unsure`. Falling back loses both: the tightening is the cost, and
  an address between the bands is held as before. The runner gate already read the score in this
  case (v14), so in `watch` code runs are unchanged; in `enforce` the hold no longer covers them.
  The cost: while the model gives no answer, an address the score allows is let in and not held, so
  in `enforce` it can also spend, mint keys, send to URLs and run code. A flood that spends the
  sign-up rate key buys that window, and so do renames that spend the company rate key, which needs
  no new account: a company name the model would doubt but that is in no series then passes on its
  founder's score. The screened facts record `model_capped` for each, and no alert reads them yet.
  The company-name check takes the same rule. Holds written before v18 stay until staff accept them.
  `runnerDecision` is no longer written; attempts written before keep it and the gate still reads
  it. With this, each api process reads the prompt once as it starts without waiting, and a read
  unsettled for 2 minutes no longer holds the next one off, so a truly hung read may leave one held
  connection per process every 2 minutes rather than no copy for the life of the process. Amends
  decisions 4 and 6, v11, v13, v14 and v17.
- v19 (2026-12-06, captain: Sergio Cardenas): the decision model asks Jev through our own AI gateway,
  answering the three reasons decision 6 gave against it. (1) OpenAI's wire only: the gateway gains
  `POST /v1/systemone`, a pass-through of Jev's own wire on the project's TypeSafe model provider, with
  the key's limits, budget, spend and trace (specs/ai-gateway/systemone-endpoint.feature). (2) A virtual
  key held as a secret: two keys, one for sign-ups and one for company names, live in the screening
  prompt project beside the TypeSafe provider, minted by an operator (runbook:
  dev/docs/runbooks/sign-up-screening-gateway-keys.md), never in code; organization holds them as
  optional secrets and reads the gateway's address from shared config. (3) Traced past the 90-day sweep:
  both keys set trace content `structural`, so their spans keep timings, tokens, cost and status but
  never the text or the answer (specs/ai-gateway/trace-content.feature). A routing policy maps the alias
  `sign-up-screening` to one Jev version and each key's `models_allowed` names only that version; the
  pinned version is priced so the budget counts it.
  No fallback to `JEV_API_KEY`: a gateway that is down, slower than the 2-second limit, or answers with
  an error gives no answer, and the score's bands decide (v18). A 429 or the gateway's own 402
  `budget_exceeded` (the key's limit or budget spent) records the quiet `model_capped`; a 401, a 404, a
  402 relayed from TypeSafe or any other error records `model_failed` and is reported, since only a
  broken key, route or provider account answers those. No sign-up key, no model; no company key, no
  answer for company names. Each key sets trace content `structural` before its secret is handed over.
  The decision model is marked metered by the gateway, so instant-eval-judge sends it once and writes no spend row of its own. The
  Ops checkup gains a row naming each key that is refused or missing the alias, and the sign-up key
  when it is not set; a missing company key passes with a warning, as the app only warns of it; the cloud,
  which runs no checkup page, checks the key's model list as the runbook says. Each check is a trace in
  the screening prompt project: the call sends a `traceparent` derived from the screening id and an
  `X-LangWatch-Metadata` naming only the door and the prompt version, and a worker subscriber on the
  screened fact records the outcome as that trace's parent span there: the verdict, the layer that
  decided, the model's answer and probability or its no-answer reason, and the prompt version, never an
  address, name, domain, IP or text. Amends decision 6, its rate key and the decision model constant.
- v20 (2026-12-06, captain: Sergio Cardenas): refusals now refuse in `enforce`. A sign-up the score
  or the decision model refuses gets no account: the email door after its link is opened, the
  passkey door after its ceremony and Google, GitHub and SSO in the user-create hook all answer
  `closed`, `auth_sign_up_closed`, "Sign-ups are closed for now." (decision 4); the address step
  still always sends the link. An invited address, or one an organization's own connection
  governs, is let in under review instead. With no model answer the score's bands decide (v18),
  so an outage never refuses an address the score allows. A company refused in `enforce` puts
  its founder under review at once and records `SignUpScreeningRefused { screeningId, userId }`
  in the same write as the screened fact, so a failed write keeps neither and the next check
  screens again. account-suspension reacts with ADR-209's `suspend`, its actor the sign-up
  screening (a new actor kind, recorded as the system's `sign-up-screening`), once per screening
  in the account's whole suspension history, and only while the review still waits. A paying
  organization's member and an account staff accepted are never refused. `watch` and `off`
  refuse nobody, so switching to `watch` stops new refusals; accounts already switched off stay
  off until staff lift them. Cards say "Sign-up refused" in `enforce`. The company switch-off
  asks no passkey approval: a lift restores the account, but keys ADR-209 revoked stay revoked, so
  a wrong refusal costs the founder their keys. A failed read of whether staff accepted the
  founder stops the company check. Amends decisions 4 and 7.
- v21 (2026-12-07, captain: Sergio Cardenas): the company switch-off runs only where every
  organization the founder belongs to is theirs alone (ADR-209's own standing). A founder who
  shares an organization with other people is not suspended: that membership, the keys attributed
  to them there and the account are left alone, and the founder stays under review, held at the
  gated doors with the refused company, for staff to decide. A screening's suspension reads the
  standing again before every step and stops at the first that finds a shared organization, run
  or rerun, leaving it in `needsHuman`. A join landing during one step's owner calls is seen at the
  next step: what that step changed stays, named in `needsHuman` for staff to lift. Amends v20.
- v22 (2026-12-18): the decision model leaves TypeSafe's Jev. organization asks the gateway's
  `POST /v1/decisions` on the OpenAI Decisions wire, one `choice` question named `sign_up_identity`
  with `allow` and `refuse`, and reads the refuse probability from the answer's probabilities. Each
  screening key is bound to an OpenAI model provider in the screening project, its alias
  `sign-up-screening` pointing at one OpenAI model. Decision 9 holds for the new model: the 0.40/0.75
  bands were tuned on Jev, so `SIGN_UP_SCREENING_MODEL` goes to `watch` before the cutover, the eval
  key is bound to OpenAI first and `dev/dogfood/signup-screening` re-tunes the bands, and the model
  returns to `enforce` only after the passing bands are deployed. The old code asks `/v1/systemone`
  and the new code `/v1/decisions`, so a key rebound in place gives no model answer to whichever
  pods do not match it during the rollout; the score decides for them (v18). Minting new OpenAI keys
  and swapping the secrets in the same rollout avoids that window. Amends decision 6 and v19.
- v23 (2026-12-21): the decision model runs on EU providers only and never on TypeSafe's Jev or
  OpenAI's Decisions API. organization posts to the gateway's `POST /v1/messages` itself, no longer
  through `InstantEvalJudgeApi.classify`: the prompt's instructions and both options as the system
  text, the sign-up text as the one user turn, and a forced `answer` tool holding `label` and
  `refuse_probability` (a percentage, 0 to 100, read as a share). Each screening key is bound to an
  AWS Bedrock provider limited to EU regions, its alias `sign-up-screening` pointing at the EU
  inference profile `eu.anthropic.claude-haiku-5-5`. On the eval set the bar was Jev's own result
  (98.1% bad sign-ups refused, 99.0% real allowed at 0.75); this body scored 100% and 100% in three
  of three runs of a one-off script that called Bedrock directly and is not kept, with no banned row allowed and no real row refused at the 0.40/0.75 bands, 5 to 7
  rows unsure, p95 0.6 to 0.7 s and about 0.11 USD per 1,000 sign-ups. The bands stay. OpenAI's
  Decisions API and Claude Sonnet missed the real-allowed mark; per-option probabilities from Haiku
  missed it in two of three runs. A forced tool call turns Haiku's thinking off, which keeps it under
  the 2-second limit. An answer whose label its probability contradicts at the bands is no answer,
  so a refuse given as 0.92 for 92% is not read as allow; the schema's 0 and 100 bounds came after
  those runs. The repeatable check is `dev/dogfood/signup-screening` through the gateway, which must
  pass before `enforce`. The code before it asks `/v1/systemone` on the TypeSafe keys (v22 was not released) and the new code
  `/v1/messages`, so two
  new keys are minted and swapped in by the same rollout, the old ones kept as they are for rollback,
  with `SIGN_UP_SCREENING_MODEL` at `watch` until the
  new pods serve. Amends decision 6 and v22.
- v24 (2026-12-24): the decision model is told when the person signs in with Google. Two real founders
  were let in at sign-up and then held by the company-name check, because their company name did not
  match their work domain and the model was never told how they signed in. The text now carries a
  `sign-in` line, ours and never typed: a Google account, or a Workspace account on the email's own
  domain when the profile says so. At a company and at an existing account's first gated door it is read
  from the account's linked sign-in methods, which keep no Workspace domain. That read has its own
  half second before the model's two, so the two waits together take up to 2.5 s; one that fails or runs late is
  reported and says nothing. What the line is worth stays in the versioned prompt, in an optional
  `googleSignIn` text added to the instructions only when the line is there, so every other sign-up is
  asked exactly as before: strong evidence on a company's own domain, weak on a free mailbox, never an
  automatic allow, since bulk accounts sign in with Google too. An image older than this one refuses a
  prompt holding that text, so its version is tagged `production` only after the rollout, and the tag
  moves back before a rollback. The score is unchanged: it held neither of them. Amends decision 6.
- v25 (2026-12-25, builder, paid-seat release): an account under review that holds an enabled seat
  in an organization on a paid plan is released, and the release is an accepted fact, recorded
  through Accept's own path at the first gated door or read of the waiting accounts that sees the
  seat. The release stays when the seat goes. An accept that fails to save is reported and frees the
  account for that read only: the next one tries again, and a seat gone by then leaves it held. While staff have an account switched off it stays
  held; once they switch it back on, a paid seat releases it like any other. Amends v6 (11).
