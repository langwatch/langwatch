# ADR-003: The Stripe callback answers after the signature check and the worker handles the event

**Date:** 2026-12-28

**Status:** Accepted

> One-line: `POST /api/webhooks/stripe` **verifies, checks the mode and queues** the event on billing's
> own pipeline, then answers; a **command handler in the worker** runs today's handling with the
> queue's retries, and a licence purchase is **claimed per checkout session** and minted only when paid.

## Context

- The callback ran every handler inside the request: a 2 s consistency wait
  (`billing-stripe-webhook.service.ts`), Stripe API reads, licence signing and mail. A slow reply
  makes Stripe retry a delivery that is still being handled.
- Licence renewals already hold a per-invoice claim (`license-renewal.service.ts`, table
  `LicenseRenewalClaim`). A first licence purchase had no claim and did not read `payment_status`.
- Nothing compared an event's `livemode` with the configured key's mode.
- The route answered at `/api/webhooks/stripe` and, by the literal family's default, at
  `/api/v1/webhooks/stripe`. Stripe, paymentsim and haven all use the first.

## Decision

1. **Receive, then hand off.** The receipt service verifies the signature over the raw bytes (unchanged),
   refuses a mode mismatch, sends `processStripeEvent` with the verified event, and answers
   `{ received: true }`. Precedent: a work-doing command that returns no events and throws to be
   retried, `eventing/credit-auto-top-up.pipeline.ts` (`CheckAutoTopUpCommandHandler`). Rejected: a
   process-manager intent fed by an appended event, because the event log keeps billing events
   forever and no event carries personal data (`dev/docs/ARCHITECTURE.md` §9); the queue payload is
   transient.
2. **Group lifecycle events by subscription.** The command retains the Stripe event id as its
   aggregate id. Subscription updates and deletions, subscription checkout completion, and
   subscription paid/succeeded/failed invoice deliveries share the Stripe subscription id as
   their queue group key, serializing the provider read and local write across workers. Other
   events use their event id. A job whose retries run out blocks its group until an operator
   retries it; other subscriptions and independent events continue. It is never dead-lettered,
   because the job is the only copy (`dev/docs/ARCHITECTURE.md` §9,
   `dev/docs/runbooks/group-queue-blocked-groups.md`).
3. **No processed-event table.** The licence purchase claim covers repeats of a checkout; every other
   handler keeps the idempotency it had when it ran in the request (credit purchases by session id,
   renewals by invoice, subscription sync by state). New code adds no per-event delivery table
   (`dev/docs/ARCHITECTURE.md` §9, ADR-179 text).
4. **A licence purchase is claimed per checkout session.** It reuses `LicenseRenewalClaimRepository`
   with the checkout session id (`cs_…`) as the key; Stripe's id prefixes keep it apart from invoice
   ids (`in_…`). Precedent: `services/credit-auto-top-up-settle.service.ts` keeps an invoice id in a
   checkout-session column. The order is claim, sign, keep the signed key on the claim, then record it
   in the licence registry and mail it, then mark delivered. Signing has no side effect, so a failure
   before the key is kept leaves nothing behind; renewals get the same order. A retry records the
   kept key again and reads `license_already_registered` as already recorded; any other registry
   failure keeps today's rule: reported, and the mail still goes out (`license-purchase.service.ts`).
5. **Only a paid session mints.** `payment_status` must be `paid`; `checkout.session.async_payment_succeeded`
   takes the same path, so a delayed payment still gets its licence once it settles. A session with
   `no_payment_required` (nothing to pay) mints nothing either and logs at warn with its own message,
   so an operator can issue that licence by hand.
6. **A mode mismatch is refused.** An event whose `livemode` differs from the secret key's mode
   (`rules/stripe-mode.rules.ts`, no key reads as live) is answered 400 and logged at warn.
7. **Refusals log at warn.** A missing signature, a failed verification and a mode mismatch are
   the sender's and answered 4xx; they log at warn. A missing signing secret is this
   deployment's to fix and still logs at error, as does a handler failure.
8. **No `/api/v1` twin.** `.withAddressing("literal", { v1Twin: false })`, as the other provider
   callback, `enterprise/modules/scim/process/src/transport/scim-webhook.rest.ts`.

## Constants

| name                 | value                                     | purpose                                                                      |
| -------------------- | ----------------------------------------- | ---------------------------------------------------------------------------- |
| pipeline             | `billing_stripe_webhook`                  | the command-only pipeline                                                    |
| command              | `lw.billing.process_stripe_event`         | one verified Stripe event                                                    |
| aggregate type       | `stripe_event`                            | aggregate id = Stripe event id; queue group = subscription id for lifecycle events, otherwise event id; retention class `indefinite` (it appends nothing)   |
| purchase claim lease | `LICENSE_PURCHASE_CLAIM_LEASE_MS` = 5 min | as the renewal lease: longer than signing, recording and mailing one licence |

## Invariants

| invariant                                         | how                                                       | test anchor                                |
| ------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------ |
| one checkout session, one licence in the registry | claim by session id; registry write after the key is kept | `license-purchase.service.unit.test.ts`    |
| an unpaid session mints nothing                   | `payment_status` check before the claim                   | same                                       |
| the reply never waits on handling                 | receipt only sends the command                            | `billing-stripe-webhook.rest.unit.test.ts` |
| a handler failure is retried                      | command handler throws on an error result                 | `stripe-webhook.pipeline.unit.test.ts`     |

## Assumptions

| assumption                                                                          | what breaks if false                                                      |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| the worker composes billing with the same Stripe secrets as the api                 | queued events fail and block their groups                                 |
| the worker has `STRIPE_LICENSE_PAYMENT_LINK_ID` and `LANGWATCH_LICENSE_PRIVATE_KEY` | a licence checkout is not recognised, or signing fails and blocks         |
| the Stripe endpoint sends `checkout.session.async_payment_succeeded`                | a delayed payment never gets its licence                                  |
| Stripe event payloads fit the queue's job size                                      | large events fail to enqueue; the callback answers 500 and Stripe retries |
| a crash between mail and mark-delivered is rare                                     | the same key is mailed again (never a second licence)                     |

## Gates

| path                   | reversible?                   | blast radius                        | gate                                           |
| ---------------------- | ----------------------------- | ----------------------------------- | ---------------------------------------------- |
| receipt + handoff      | yes                           | large (all billing events)          | unit tests, paymentsim integration suite, CI   |
| licence purchase claim | yes (claim rows are additive) | money                               | unit tests for duplicate, failure-once, unpaid |
| v1 twin removal        | yes (one option)              | small: nothing in the repo calls it | route unit test, generated OpenAPI and SDK     |

## Schema

None. `LicenseRenewalClaim.stripeInvoiceId` also holds a first purchase's checkout session id;
the repository's doc comment says so.

## Rejected alternatives

- Inbox table of received events: a new table where the claim already covers the purchase.
- Queue dedup by event id for days: the claim covers repeats, and a long dedup would also swallow a
  redelivery an operator asks Stripe for.
- Fetching the event from Stripe by id in the worker: an extra API call and a paymentsim change for
  data the verified delivery already holds.

## Consequences

- Positive: Stripe gets its answer in milliseconds; a licence checkout mints once.
- Negative: an event that fails all its retries blocks its queue group until an operator retries
  it from Ops. For subscription lifecycle events this also delays later events for that subscription,
  not unrelated subscriptions.
- Rollout: drain already queued event-id groups before enabling the new subscription-id routing
  so deliveries queued under the two routing schemes cannot overlap.
- Negative: a checkout handled before this change has no claim, so resending its event by hand can
  still mint a second licence.
- Neutral: handlers run in the worker, so their logs move there.

## Revisions

- v1, 2026-12-28: drafted from the map; forks decided by the precedents cited above. Red-team round 1
  (other vendor) moved the registry write after the claim keeps the key, dropped the event-id dedup,
  and re-cited the twin and mode precedents. Round 2 (other vendor) showed a retry after the registry
  write would be refused by the registry and never mail; a re-record of the kept key now reads
  `license_already_registered` as done. Kept as before, not reopened: a first registry write that fails
  is reported and the licence is still mailed (the existing rule; follow-up if it should retry instead).
- v2, 2026-12-29: review round on PR #11480. Spent retries now block the event's group
  instead of dead-lettering (ARCHITECTURE.md §9 and the blocked-groups runbook decide it; the earlier
  dead-letter choice had no precedent). `no_payment_required` gets its own warn. Rollout assumptions
  for the worker's settings and the async payment event added. Not changed: subscription events stay
  unordered, as Stripe delivers them; that predates this change.

- v3: subscription update deliveries now use their subscription id to read current status and
  quantities from Stripe before applying them (#11491). A failed provider read fails the command
  for retry; an already-cancelled record is not cancelled again.
- v4: lifecycle deliveries for the same Stripe subscription share a worker queue group so a
  stale read cannot race a cancellation or another quantity write. Event aggregate identities
  and retry semantics remain unchanged.
