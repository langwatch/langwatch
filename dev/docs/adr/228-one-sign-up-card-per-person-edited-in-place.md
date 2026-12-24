# ADR-228: Each person gets one sign-up card in #new-signups, drawn from stored state and edited in place by a Slack bot

**Date:** 2026-12-08

**Status:** Accepted

> One line: the organization module keeps **one card per inbox** in a new **`SignUpCard`** table; every sign-up
> event (front-door refusal, screening verdict, organisation created, company check, old-account check, join,
> staff Accept, Switch off, a second sign-up for the inbox) is **folded into the card's state by its own key**,
> and the Slack message is **redrawn from that state** through the **ops bot token** with `chat.update`, its
> history one **thread line per event**; with no bot configured the same card goes through today's webhook.

## Context

- One sign-up can post up to three cards from three modules that do not know each other: auth's blocked card
  (`modules/auth/process/src/services/signup-announcement.service.ts`, email door only), organization's screened
  card (`modules/organization/process/src/services/sign-up-screening-announcement.service.ts:46-77`) and the
  new-organisation card (`organization-initialization.service.ts:152`). Identity posts a fourth kind for SSO joins
  (`sso-arrival.service.ts:361`). They disagree ("allowed", then "under review"), print their words twice
  (`packages/internal-slack/src/notice.ts:80-86`) and hide who decided.
- Every one posts through an incoming webhook (`SLACK_CHANNEL_SIGNUPS`, `packages/secrets/src/shared-secrets.ts:82`).
  A webhook can only post: no edit, no thread, no message id back.
- Ops already posts through the Slack Web API with a bot token
  (`modules/ops/process/src/channels/http/http.slack-alert.channel.ts:41`, token
  `SLACK_BUG_REPORTS_BOT_TOKEN`, `modules/ops/contract/src/ops.config.ts:91`).
- ADR-223 owns screening: one `SignUpAttempt` row per screening, several per person (doors `social`, `passkey`,
  `email`, `existing`, `company`), linked by `userId` only after the account is written. Front-door refusals
  (`checkSignUp`, rate limits, human check) write no row at all. Events carry no personal data (§9).
- The screened subscriber is at-least-once and runs 15 s after the fact (`sign-up-screening.pipeline.ts:90,107-121`);
  its pipeline's aggregate is one screening, so nothing orders two events of one person.
- Owner-approved direction (the mock in this PR's description): one message per person, at most two short lines
  plus buttons, words once, the AI judge named with its confidence, a banned domain called banned, every door's
  refusal posted, one look.

## Decision

1. **The card belongs to the organization module, as its own aggregate.** Organization owns screening, the
   attempts and the sign-up channel's posts already. Every card event is one `recordSignUpCardEvent` command on a
   new `signup_card` pipeline whose aggregate id is the card key (decision 2). Organization sends it from its own
   services: `checkSignUp`'s refusals in the api request (the api role sends commands, record §9), and the
   screening, review, organisation, join and switched-off reactions in the worker. Auth's own refusals (rate
   limits, failed human check) are auth's facts: auth records `sign_up_blocked` (ids and enums, a `blockId`) on its
   own pipeline and keeps the address by `blockId` for 24 hours in the Redis it already uses; organization's peer
   subscriber reads it once through `AuthApi.findBlockedSignUp` and sends the command (ADR-179: a cross-module fact
   is an event, never a new `*Api` push). Identity's SSO join is a membership organization records itself. Auth and
   identity keep no Slack channel for #new-signups. Rejected: a new module (one table, one pipeline);
   `OrganizationApi.recordSignUpCardEvent` called by auth (a new `*Api` pushing a fact, ADR-179 decision 1).
2. **One card per inbox.** The card is found by `inboxOf(email)` (`organization/contract/src/inbox.ts:13-24`) on
   its row, and its key is a random id (v3; a plain inbox hash could be matched by anyone holding the address), so
   `riley+lw1@mailbox.example` and `riley+lw2@mailbox.example` land on Riley's card and a second sign-up for that inbox is a
   thread line, not a new card. An address with no inbox shape is keyed by itself. Rejected: `userId` (none
   before the account exists, none ever for a refusal); a column on `SignUpAttempt` (several rows per person, and
   refusals have none).
3. **The message is drawn, never patched.** The table keeps the card's state; `applyCardEvent(state, event)` is a
   pure fold and `renderSignUpCard(state)` a pure render, both in `rules/`. The fold is idempotent per event key
   and order-free: the verdict is the verdict-bearing event with the latest **own** time (staff Accept or Switch
   off beat any screening; a screening beats a front-door refusal at the same moment), chips merge by kind, and
   thread lines are a set keyed by event key, shown in time order. Rejected: sending each event's own text
   (order decides the result; a replay adds a line).
4. **The card's own ordered lane does the concurrency.** The `signUpCardSync` subscriber on `signup_card` handles
   each recorded event. Subscriber jobs are grouped by `tenant/job/aggregateType:aggregateId`
   (`packages/eventing/src/services/queues/queueManager.ts:382-405`), so one card's events run one at a time, in
   order, while other cards run beside it; delivery is at least once and a failure is retried by the queue with
   backoff without blocking other cards (record §9). The handler: read the card row; skip a key already in
   `appliedKeys` (ADR-179 decision 3, the accumulating form); fold; post or `chat.update` the render; post the
   thread lines not yet in `postedLineKeys`; save. Slack down throws, and the queue retries. A crash after Slack's
   OK and before the save is the one case the queue cannot see: before each post the handler saves the time of
   that attempt (`postingSince`); a retry searches `conversations.history` only within 5 minutes either side
   of it for a message whose metadata carries the card's own random `messageKey`, and adopts it; a line is written to `pendingLineKey` before it is posted, and a `pendingLineKey` left behind is
   first looked up in `conversations.replies`. The command carries the event key as its idempotency key
   (`packages/eventing/src/services/commands/commandDispatcher.ts:56-64`); the store collapses duplicates only on
   read (`eventStoreUtils.ts:114`), so a second `checkSignUp` for one sign-up may still reach the subscriber, and
   `appliedKeys` is what makes it a no-op. Thread replies keep the order the
   lane posted them; a line posted more than two minutes after its event starts with that event's own time
   (Slack already shows the post time), and the card shows the latest word by its own time.
   Rejected: a row lock, a sync lease and a 60 s sweep (v1): the group queue already orders per aggregate and
   retries; per-person ordering on the screening pipeline (its aggregate is one screening, several per person).
5. **The ops bot token is the one internal bot token.** `SLACK_BUG_REPORTS_BOT_TOKEN` moves to
   `packages/secrets/src/shared-secrets.ts` as `internalSlackBotToken`; ops reads it from there, same name, so
   production needs no new secret. Organization adds one plain config, `SLACK_SIGNUPS_CHANNEL_ID`. Token and
   channel set: the bot posts, edits and threads. Either missing: the webhook posts the card when it first turns
   visible and again on each verdict change, new look, no edits and no thread. One message per person holds on the
   bot path only. Rejected: a second bot and secret (two installs to
   rotate); dropping the webhook now (production has not been checked for the token).
6. **One Slack Web API client in `packages/internal-slack`.** `postMessage`, `updateMessage`, `findOwnMessage`
   (history or replies, by metadata key), with the redirect refusal, timeout and `ok` reading ops has today.
   Ops' `HttpSlackAlertChannel` moves onto it in the same PR. Automation's customer delivery
   (`slack.web-api-delivery.channel.ts`) stays: it maps customer-facing refusals and is not internal.
7. **One look.** Every sign-up card is `sign-up-card` in `@langwatch/internal-slack`: a coloured bar, line 1
   `icon Verdict · Name · address` (name dropped when empty or equal to the address), line 2 chips joined by
   `·` (door, who decided, company with its series count, organisation), buttons by verdict (allowed: Ops;
   held: Accept and Switch off; refused with no account: none), each acting on the account the verdict's own
   event named. No fields, no screening id. The message has no
   visible top-level text: the words print once; notifications read the attachment's fallback. It replaces
   `sign-up-screened`, `blocked-sign-up` and the #new-signups use of `new-organization`. The flood digest keeps
   its own post, in the same look.
8. **Who decided is a chip.** Rule words from the signal table; when `decidedBy = model`, `AI 93% fake` from the
   screened fact's `modelRefuseProbability` (rounded, percent of refuse). A banned domain gets its own policy
   reason, `banned_domain`, and the chip `Banned domain`; the person still sees the same "use a permanent
   address" refusal, so the words give an attacker nothing.
9. **Floods stay one post; visibility is a stored state with fixed moves.** Every refusal, front door and
   screening alike, is folded into its person's card, flood or not. `announcement` moves only like this, inside
   the fold, so a replay (same key, no state change) moves nothing:
   - a fold that would show a card not yet posted (`null`, `held`, `digest`): a refusal while more than 10 cards
     turned visible-or-held by refusals in the last 15 minutes → `held`; anything else → `card` (the handler posts
     it, refusal lines included);
   - the digest, the scheduled process manager that stays on `signup_screening`
     (`sign-up-screening.pipeline.ts`, v3): every `held` → `digest`, one message;
   - `card` never moves back.
     `SignUpAttempt.announcement` is no longer written (column kept, expand only; dropped in a follow-up), so
     "was this person announced" has one answer. Auth's per-minute Redis tally and its summary card are deleted.
10. **Which events open a card.** Any event may edit an existing card. A new card opens for: a front-door
    refusal, a screening verdict at the `social`, `passkey` or `email` door, a held `existing` or `company`
    screening, a join. A second sign-up for an inbox with no card opens one; with a card, it adds a thread line.

## Constants

| name                         | value                                        | purpose                                                                   |
| ---------------------------- | -------------------------------------------- | ------------------------------------------------------------------------- |
| `SIGN_UP_CARD_PIPELINE_NAME` | `"signup_card"`                              | the card's pipeline and aggregate type                                    |
| front-door refusal key       | `refused:<door>:<reason>:<10-minute bucket>` | `checkSignUp` asked several times for one sign-up appends one line        |
| blocked address kept by auth | 24 hours                                     | long enough for the peer subscriber's retries                             |
| `SIGN_UP_CARD_METADATA_TYPE` | `"signup_card"`                              | Slack message metadata event type carrying the card's random `messageKey` |
| flood                        | > 10 refusals in 15 min                      | unchanged from ADR-223                                                    |
| card retention               | 90 days: rows with the sweep, events by TTL  | the card's state holds the address                                        |

## Invariants

| invariant                         | meaning                                                                                                                                                                                                                                                             | how / test anchor                                                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| one message per person (bot path) | every event for one inbox lands on one Slack message                                                                                                                                                                                                                | unit: 6 events through the card lane, memory Slack holds 1 message and 6 replies                                  |
| no refusal hidden                 | a front-door refusal whose Slack call failed is posted on the queue's retry                                                                                                                                                                                         | unit: Slack down on the first attempt, the retry posts it                                                         |
| one lane per card                 | two events for one card never run at once                                                                                                                                                                                                                           | eventing integration over the Redis group queue: two commands sent together for one card, both keys applied (v4)  |
| a digested person comes back      | a refusal on a `digest` card the next day posts the card                                                                                                                                                                                                            | unit                                                                                                              |
| replay changes nothing            | the same event twice leaves the same message and the same thread                                                                                                                                                                                                    | unit: record twice, same render, same reply count                                                                 |
| order changes nothing             | any arrival order gives the same final card                                                                                                                                                                                                                         | unit: all permutations of 4 events, one state                                                                     |
| flood decided once                | a refusal replayed after the flood window posts nothing new                                                                                                                                                                                                         | unit: held at t=0, replay at t=16 min, no post                                                                    |
| crash leaves no twin              | a crash after Slack's OK and before the save adopts the posted message or line                                                                                                                                                                                      | unit: Slack OK then throw, retry finds it by metadata                                                             |
| words once                        | no visible top-level text on a coloured card                                                                                                                                                                                                                        | render unit test                                                                                                  |
| refusal text unchanged            | a banned domain refuses with the "permanent address" words                                                                                                                                                                                                          | spec `sign-up-banned-domains.feature`                                                                             |
| no personal data in events        | `SignUpCardEventRecorded` carries the random card key, a hashed event key and enums, no account or organisation id (v4); `sign_up_blocked` carries a `blockId` and enums; the Slack metadata key is the card's separate random `messageKey`, never the card key     | schema test on both events; unit: no `userId` in any sent command                                                 |
| erased means gone                 | erasing a user leaves only a tombstone (no address, no details, no state) that refuses a new card for that inbox or account until the 90-day sweep (v4); on a card other accounts share, only that account's details, lines and address go, and a marker refuses it | unit: a late event and a late lane run after erasure post and send nothing; store contract on memory and Postgres |

## Assumptions

| assumption                                                                                                               | what breaks if false                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Production sets `SLACK_BUG_REPORTS_BOT_TOKEN` (read in code: terraform does not; it may sit in the hand-made env secret) | the bot path stays off and the webhook posts as today; nothing breaks                                                               |
| The group queue keeps one lane per aggregate on every worker (`queueManager.ts:382-405`, record §9)                      | two events of one card could run at once; the thread could get a line twice                                                         |
| The bot can be invited to #new-signups with `chat:write` and `channels:history`                                          | without history, a crash between post and save can leave a second message (logged)                                                  |
| Sign-ups stay under a few hundred an hour                                                                                | one lane per card, so volume is not the limit; Slack's ~1 update per second per channel is, and the queue's backoff absorbs its 429 |
| `inboxOf` stays the one inbox rule (ADR-221)                                                                             | aliases split onto two cards                                                                                                        |

## Gates

| path                                | reversible?                | blast radius   | gate                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------- | -------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SignUpCard` table (expand only)    | yes (unused table)         | internal       | migration reviewed; repository contract test on memory and Postgres                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| card row holds the address          | no (personal data)         | internal       | erased with the user (by `userId` and by address) into a tombstone, swept at 90 days with it; contract test for both. Trade-off (v4): the tombstone keeps an unkeyed sha256 of the inbox for at most 90 days, so a candidate address can be matched against it in that window; a keyed hash needs a server secret organization does not hold today (follow-up). Rollback path: a revert must ship `DELETE FROM "SignUpCard"` as a data migration, since base code neither erases nor sweeps the table (written in the PR description) |
| bot path on                         | yes (unset the channel id) | #new-signups   | unit tests with memory Slack; screenshot proof of real Block Kit renders                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| token moved to shared secrets       | yes                        | ops bug alerts | ops notifier suite unchanged and green                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| refusal reason `banned_domain`      | yes                        | every sign-up  | the person-facing text pinned by spec                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| auth's blocked card + tally deleted | yes (revert)               | #new-signups   | front-door refusals covered by the card tests per door                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

## Schema

Postgres, organization-owned, expand only (v3: as built; the applied keys live in `state`):

```prisma
/// One person's card in #new-signups (ADR-228): the state it is drawn from, each event's personal
/// details, and its Slack message. Found by its inbox; swept at 90 days, deleted on erasure.
/// Platform-wide. Owned by the organization module.
model SignUpCard {
  /// A random id, the card's aggregate id in the event log: nothing links it to a person once
  /// this row is erased.
  cardKey        String   @id
  /// The inbox the card is found by (`cardInboxOf`): every alias of one inbox shares it.
  inbox          String   @unique
  /// The first address seen for this inbox.
  email          String
  /// Each event's personal details (address, company and organisation names), by event key.
  details        Json     @default("{}")
  /// The card lane's fold: verdict, chips, thread lines, applied keys, announcement. Null until then.
  state          Json?
  /// The verdict word, beside the state, for the flood count and the digest.
  verdict        String?
  /// null not shown yet, `held` for the flood digest, `digest`, or `card` shown.
  announcement   String?
  /// Live card: every account linked to its inbox. Tombstone or marker: the accounts it refuses.
  userIds        String[] @default([])
  /// Event keys whose thread line Slack has.
  postedLineKeys String[]
  /// Line keys of an erased account scrubbed from a live card, for its lane to delete in Slack.
  scrubbedLineKeys String[] @default([])
  /// Counts scrubs of an erased account: a lane's save from before one fails and is retried.
  scrubs           Int      @default(0)
  /// The line being posted when a run stopped; looked up in the thread before it is posted again.
  pendingLineKey String?
  slackChannel   String?
  slackTs        String?
  createdAt      DateTime @default(now())
  updatedAt      DateTime @updatedAt

  @@index([userIds], type: Gin)
  @@index([announcement, createdAt])
  @@index([createdAt])
}
```

## Rejected alternatives

- A column on `SignUpAttempt`: one row per screening, none for refusals.
- Thread lines as one edited reply: idempotent for free, but the history stops reading as a thread (the mock).
- A row lock, a sync lease and a sweep (v1): the card's aggregate lane orders and retries per card already
  (decision 4).
- A new bot token: a second install to own and rotate.
- Moving automation's customer Slack delivery (`slack.web-api-delivery.channel.ts`, `slack.web-api-transport.channel.ts`) onto the shared client: different refusals, inside a module, not internal.
- Keeping `SignUpAttempt.announcement` as the flood record: front-door refusals have no attempt row, and two records of "announced" disagree.

## Consequences

- Positive: one card per person that always shows the latest word; every door's refusal visible; one look.
- Negative: a new table with personal data (swept and erased like the attempts). Until production has the bot,
  the webhook still cannot edit, so a person may get one post per event there (new look, words once).
- Neutral: ops' bug-report alert moves onto the shared client with no change in what it posts.
- Known limits, accepted (final review, 2026-12-09): each is a rare crash window, logged, with no
  wider data exposure. (1) A crash between a thread reply's post and its save, after an erasure,
  leaves that reply in Slack. (2) The webhook cannot take a post back, so a card erased while the
  webhook posts it is only logged. (3) A crash before `keepUnsent` loses that event's resend.
  (4) When Redis fails on both of auth's tries, the blocked sign-up is logged, not carded.
  (5) When identity's join fact fails to send after the membership is written, no join line shows.

## Open questions

- Production token and channel (owner: ops, after merge): invite the bot to #new-signups, add `channels:history`,
  set `SLACK_SIGNUPS_CHANNEL_ID`. Then remove the webhook path (follow-up).
- "Already switched off" for a company series through the suspension module (follow-up, optional).

## Revisions

- v1 (2026-12-08, captain: the parent session acting as owner for this build): drafted from the approved mock and
  the split. Defaults taken without asking: alias tries are a thread line (parent's default), the digest stays
  one post, the ops token is reused with one new channel setting.
- v1 red-team (2026-12-08): two refuters (reuse, races and rollback); no other-vendor judge configured here.
  Folded in: (1) a flood dropped front-door refusals, which have no attempt row: the flood stamp now lives on the
  card row, set once at creation, and the digest reads cards; (2) two records of "announced": attempts stop
  writing theirs; (3) a replay after the flood window posted a second time: the stamp makes it a no-op;
  (4) a revert left addresses in a table base code never erases: the rollback must delete the rows.
- v1 judge (2026-12-08, judge_vendor: same, fable): FAIL with six cases, all folded in: two workers posting the
  same line (one sync lease per card); a front-door refusal lost when its request-time post failed (fold in the
  request, sync in the worker, a 60 s sweep); `announcement` set once could not express a digested person coming
  back (fixed moves); the webhook path cannot hold one message per person (claim narrowed to the bot path, webhook
  posts on first show and verdict change); look-back from the row's creation, not the claim; thread order is
  Slack's post order, each line carrying its own time.
- v2 (2026-12-08, captain: the parent session acting as owner, review of v1): decision 4 rebuilt on eventing. The
  card is its own aggregate keyed by the inbox hash; every event is one `recordSignUpCardEvent` command, from the
  api (checkSignUp's refusals) or the worker; one subscriber per card runs in the group queue's per-aggregate
  lane, so the row lock, the sync lease, `syncUntil`, `version` and the 60 s sweep are gone. Kept: the metadata
  read-back for a crash after Slack's OK. Auth's own refusals reach the card as an auth fact and a peer
  subscriber (ADR-179), not an `*Api` push; the digest moves to the card pipeline.
- v2 red-team (2026-12-08): one refuter (correctness against eventing), no other-vendor judge configured:
  survives narrowed. Per-aggregate lanes, api-side commands and backoff holding the group's lock are confirmed
  (`queueManager.ts:598-606`, record §9); the idempotency key dedupes on read only, so the subscriber's
  `appliedKeys` skip carries the no-duplicate guarantee.
- v2 accepted (2026-12-08, captain: the parent session acting as owner): "Yes on ADR-228 v2 and the map".
- v3 (2026-12-09, captain: the parent session acting as owner, "no more gates until CI is green"): what the
  build settled, each a default with its why. (1) The digest stays on `signup_screening`'s process manager and
  reads cards: moving a scheduled lane buys nothing (p14). (2) The model-outage review digest is gone: an unsure
  card waits on Accept, so it always shows. (3) SSO joins get no line: identity's join post is removed and the
  invitation door's join is the only join line. (4) Door `social` is refined by the request's provider into
  Google or GitHub on the card. (5) Personal details live per event key in `details`, so the event stays ids
  only (§9). (6) `SignUpAttempt.announcement` is no longer read or written; the column stays (expand only).
- v3 review (2026-12-09, reviewer, judge_vendor: none): four findings folded in. (1) The card key is a random id
  found by the inbox on the erasable row, and every event key is hashed with it: once the row is erased nothing
  in the event log or Slack's metadata leads back to an address (a plain inbox hash could be matched by anyone
  holding a candidate address). (2) `inbox_taken` carries the holder's account id, so an alias try links the
  holder's card and erasure by account finds it. (3) The digest marks each held card with a `digested` event in
  that card's own lane instead of writing rows, so the lane stays the only writer. (4) A crash right after a
  thread line is posted is covered by a test of the pending-line look-up.
- v4 (2026-12-09, captain: the parent session acting as owner, an independent review from another vendor,
  judge_vendor: other): fourteen findings, each fixed with a test that failed first. (1) Erasure: a late event
  recreated the card. An erased card becomes a tombstone (`erasedAt`; the inbox stored as its own sha256; no
  address, details, state or message), an inbox the person used but never carded gets one, and `claimCard`
  refuses that inbox or account until the 90-day sweep, which counts from the erasure. The lane skips an erased
  row. (2) The fold now ranks staff decisions above any screening whatever their times, and chips are tested
  order-free over every pair of event kinds. (3) SSO joins get a line again, reversing v3 (3): identity's SSO
  grant and auth's domain auto-join call `OrganizationApi.announceSsoJoin`, which records the same `joined`
  event as an invitation. (4) The Better Auth door records a refusal only after an organisation's connection
  declined to vouch, through `OrganizationApi.recordSignUpRefusal`. (5) `linkSignUpScreening` sends a `linked`
  card event, so a watch refusal written before its account shows the account's button. (6) Unlinkability:
  account and organisation ids move from the events into the row's `details`, the smaller of the two options; the
  event log holds the random card key, hashed event keys and enums only, so once a row is erased nothing in the
  log names a person or an account. (7) The crash look-back is bounded by the row's `createdAt` and a cut-off
  search throws for a retry, never reads as absent. (8) `message_not_found` on update posts a fresh card with its
  whole thread. (9) The webhook decides from the rendered verdict. (10) An organisation line is keyed by the
  organisation id; a company check adds only its verdict line. (11) The digest is keyed by its held set and looks
  for its own post before posting, and each mark is keyed by the card and that digest, so a retry before the
  lanes marked the cards posts nothing twice and a card held again by a later flood is marked again. Accepted, with why: two refusals counted at the same moment can both see 10 shown and
  both post (the flood count is a read, not a reservation); the cost is one extra card in a flood, against a
  per-flood lock on every refusal. (12) A replay of a card Slack already holds whole makes no Slack call. The
  group queue over Redis keeps one card's events in order (tested); the in-memory queue for dev and tests does
  not order per aggregate, so ordering is only claimed on the group queue. (13) A command send that fails in the
  request is tried once more, then logged at error; auth records no `sign_up_blocked` fact when it could not keep
  the address; organization retries a missing address inside auth's 24 hours. (14) Every fixture address is an
  `.example` address.
- v4 review (2026-12-09, reviewer and the PR's CodeRabbit threads, judge_vendor: none): folded into the same
  push. (1) A digest mark is keyed by the card and that digest (see v4 (11)). (2) A claim inserts first and then
  looks for a tombstone, so an erasure racing it never leaves a live card, and details never land on a
  tombstone. (3) A new account (user's created fact, not backfilled) joins the card its address already has
  with a `linked` event, so erasing the account finds a refusal card that no screening linked; no card is
  opened for it. (4) The flood count is read when a held refusal could stay the verdict, so an older allow
  landing on it leaves it held. (5) The digest selects refusals before its limit, so held cards staff accepted
  never take a slot. (6) The tombstone's unkeyed inbox hash is a stated trade-off in Gates. (7) The flood counts refusals by when each card last turned shown or held (`announcedAt`, set by the fold and kept as a column), not by when its row began, so addresses digested yesterday that come back in today's flood are counted and held.
- v4 CI and CodeRabbit round (2026-12-09, captain: the parent session acting as owner, judge_vendor: none):
  (1) The Slack drawing moves to `SignUpCardDrawingService` so the card service stays under its 500-line
  ceiling. (2) A tie at the same moment and rank goes to the larger event key, so the verdict and who
  decided never depend on arrival order. (3) A card's account id is written to the row with its details, in
  the request, so erasure by account finds it before the card's lane runs. (4) Erasure deletes any live card
  a racing claim left on an inbox it has just tombstoned. (5) After `message_not_found`, the bot looks for a
  card it already reposted before posting again. (6) A digest and its marks are keyed by each hold (the card
  and the event that held it), so a new hold of the same cards inside the look-back gets its own summary.
  Accepted, with why: (a) a digest whose post succeeded but whose marks only partly went out can count the
  rest again in the next summary; summaries are counts, and persisting digest state needs a table for it.
  (b) A newer refusal folded into a held card before its mark is cleared with the hold; the summary counts
  cards, and that refusal stays in the card's thread. (c) With screening off, an account erased before its
  created fact is handled leaves its refusal card until the 90-day sweep; closing that needs the doors to
  link the card in the request (follow-up).
- v4 second CodeRabbit round (2026-12-09, judge_vendor: none): (1) a card turns shown or held at the lane's
  clock, not the event's own time, so refusals that arrive late still count in the flood window; (2) saving a
  state that has not seen the account yet never clears the row's `userId`, so erasure by account still finds
  the card while a link event is queued.
- v4 third CodeRabbit round (2026-12-09, judge_vendor: none): reverses v4 CI and CodeRabbit round (c). Every
  auth door that writes an account (Better Auth's after-create hook, passkey, credential registration) calls
  `OrganizationApi.linkSignUpAccount` in the same request, screened or not, so the card's account id is on
  the row before anything can erase the account; erasure never depends on reading the deleted account. The
  user_created subscriber stays as the backstop for accounts written elsewhere.
- v4 fourth CodeRabbit round (2026-12-09, judge_vendor: none): the account link claims its address's card row
  with the account id even when no card exists yet. The row is shown on no card, erased with the account and
  swept at 90 days, so a refusal card that arrives later already carries the account id and erasure finds it.
- v4 fifth CodeRabbit round (2026-12-09, judge_vendor: none): because a claimed row can be days older than its
  first post, the bot's look-back after a crash starts at the card's first post attempt (`postingSince` in the
  state, saved before Slack is called, less a 5-minute clock margin), never at the row's `createdAt`.
- v4 second independent review (2026-12-09, judge_vendor: none, captain: the owner's review lead): (A) a claim checks for a tombstone and inserts in one serializable transaction, and erasure runs serializable too, so a tombstoned inbox or account never gets a row, a crash in between commits nothing, and a claim racing an erasure is run again. (B) The bot checks the card is still live right
  before every Slack post or edit (a guarded save before each post, a read before each edit); a save that
  finds the card erased deletes what that run put in Slack and is logged, never ignored. (C) Door chips keep
  each door's earliest own time, so delivery order cannot reorder them. (D) Watch mode holds nobody: a
  refusal in watch reads Would be refused with no review buttons, even under review. (E) Slack metadata
  carries the card's own random `messageKey` (in the state, gone with the tombstone), and thread line keys
  hash with it, never with the card key the event log keeps. (F) An event whose send fails in the request
  is kept on the row (`unsent`) before the error goes up, and the digest run sends it again; auth tries its
  address write twice, then reports at error. (G) An SSO join is a fact, not an Api call: identity records `lw.identity.sso_joined` (ids only) and auth's `lw.auth.sso_auto_added` already stands; organization's peer subscribers put the Joined line and throw so the lane redelivers. `OrganizationApi.announceSsoJoin` is deleted. (H) A search returns as soon as a
  page has a match, and a crash's search covers only the last attempt's window (its saved `postingSince`,
  plus or minus 5 minutes, saved again before each new post). The page cap still holds inside that window: more than 50 pages
  of messages in those 10 minutes throws, and the retry searches the same window (accepted: #new-signups
  never sees thousands of messages in 10 minutes). Accepted as written, no change: the flood race across lanes, partial digest marks, and no line
  for an allowed company check.

- v4 sixth CodeRabbit round (2026-12-09, judge_vendor: none): a claim stores the account link in its own
  serializable transaction, and erasing an account with no card leaves an account marker that refuses a
  later claim; fault tests drive a claim and an erasure step by step through the claim's seams on real
  Postgres, and fail with the serializable erasure or the in-claim link taken out. A tombstone keeps a
  post attempt whose Slack id was never saved (`erasedPost`), and the erased card's retried lane finds
  that message in its window and deletes it. A deleted card's reset is saved before its replacement post.
  A series count stays with the company it was measured for; a company refusal in watch reads Would be
  refused. Screening keeps a social door's provider on the card before it publishes its fact. An SSO
  sign-in waits at most 3 seconds for its join fact. The memory twins honour the search window.
- v4 seventh CodeRabbit round (2026-12-09, judge_vendor: none): the series count keeps its own
  measured time, so the latest count for the same company wins in any order. A lane that cannot take
  back an erased card's post now fails after trying every removal, so its retry deletes the rest through
  `erasedPost`. Unchanged on purpose: erasure deletes the row and stops every later post; a card already
  in Slack before the erasure stays there; the spec's erasure scenario asks that the row is gone.
- v4 eighth CodeRabbit round (2026-12-09, judge_vendor: none): when a lane fails to remove what it
  wrote for an erased card, the tombstone keeps those message ids (`erasedPost.leftovers`) before the
  run fails, and the retried lane removes them with any post it finds in the search window. This
  covers an edited card, whose Slack id was saved, as well as a first post.
- v4 final review (2026-12-09, judge_vendor: none): watch mode holds nobody, so an unsure screening
  reads Allowed and an unsure company check changes nothing, with no review buttons. Each company
  keeps its own latest measured series count, so delivery order cannot change the count on show. A
  crashed thread line is looked for only around its own last attempt (`lineSince`), as the card is.
  signup_card events take the cards' 90 days in the event log through the pipeline's own retention,
  each event expires 90 days after it was written. A late event can outlive its card's row by up to
  89 days; it holds only the random card key, hashed keys and enums, and the row that tied that key
  to a person is gone. The known limits above are accepted with no code.
- v4 simulator proof (2026-12-09, captain: the parent session acting as owner): on outboundsim, a
  thread line printed its time beside Slack's own post time. A line now carries the event's time only
  when it went out more than two minutes after the event, so a late delivery still reads when it
  happened. A company check that lets the company through measures a series count of 0, which also
  clears a count an earlier check of the same name left on the card.
- v4 bot review (2026-12-09, judge_vendor: none): a card links every account on its inbox
  (`userIds`), not only its first: two accounts on one inbox are supported (exempt domains,
  invitations, SCIM). Erasing one account scrubs its details, lines and addresses from a card
  others share, writes a marker that refuses it, and its lane deletes that account's thread
  replies and redraws the card; erasing the card's only account tombstones it as before. The
  review buttons act on the account the verdict's own event named. Supersedes "a card's account
  id" (v4 CI round (3)) where it reads as one. Independent review of that change: (1) the state
  keeps each event's verdict and decision (`moves`), so a scrub refolds the verdict, who decided
  and the signals from the remaining accounts' events alone; (2) the scrub marks the erased
  account's event keys applied, so an event of it still queued folds as nothing; (3) a scrub
  counter (`scrubs`) guards every lane save, so a run that read the card before a scrub is retried
  afresh, and the lane deletes any posted reply the scrubbed state no longer holds; (4) details
  naming an erased account are refused in the same serializable write; (5) a tombstone refuses
  only the erased account and its inbox, never the others that shared the card.
- v5 CodeRabbit review (2026-12-09, captain: the parent session acting as owner): (1) each card
  event keeps its screening id in its details and a door's link binds that screening's verdict and
  moves to the account, in either delivery order (`links` in the state); a screening verdict no
  link named yet shows no review buttons, because on a shared inbox the card's first account may
  be another person's; (2) details under one event key only gain the fields they lacked, so the
  door's provider no longer hides the screening's account; (3) a card erased between its claim and
  its details sends nothing (the erased lane's cleanup is driven by the crashed lane's own retry);
  (4) a scrub keeps each scrubbed card's cleanup event unsent in its own transaction and writes the
  indexed verdict and announcement columns from its state, shows a card the erased refusal held
  once the remaining verdict is no refusal, and keeps each company's name so the remaining one
  takes the chip; (5) a first fold starts from the address that claimed the row.
