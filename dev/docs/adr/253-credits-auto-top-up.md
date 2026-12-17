# ADR-253: Auto top-up charges the saved card the same amount plus tax when spend takes the balance below a threshold

**Date:** 2026-12-15

**Status:** Proposed. Builds on [ADR-250](./250-prepaid-credits-are-spent-first.md) and [ADR-252](./252-prepaid-credits-pay-for-langwatch-models-calls.md); closes ADR-250's open question on auto top-up.

> One line: an organisation that ticks **Auto top-up** while buying credits agrees, on the record, that when billable spend leaves its balance under a threshold LangWatch charges the card saved at that checkout the **same amount plus tax** on a **one-off Stripe invoice**, at most a monthly limit; a decline turns it **off**, a bank asking for the cardholder **pauses** it with a pay link.

## Context

- Owner rules (Sergio, 2026-12-15): every charge collects the amount **plus tax**, exactly as the one-off purchase does; the credit granted is the pre-tax amount. Auto top-up is **off by default** and the customer ticks it (a pre-ticked box is not consent under GDPR Recital 32). The agreement is recorded (who, when, amount, threshold, limit, the wording shown) for Visa's stored credential rules. Money changes are proven on paymentsim, extended first where it lacks Stripe's behaviour.
- Research and proposed decisions: the auto top-up research page (15 December 2026; "Proposed design: decisions" 1 to 14, cited below as R1 to R14), drawing on Stripe's off-session, invoice and idempotency docs and Visa's stored credential framework.
- Billing already does the parts: `HttpStripeInvoicesChannel.chargeSeatInvoice` bills a one-off invoice `charge_automatically` with `auto_advance: false` (Stripe neither charges later nor retries) and pays it at once; failed payment recovery (`adrs/002-failed-payment-recovery.md`) uses the open invoice's hosted page as the pay link; the credits checkout (`HttpStripePaymentsChannel`) adds tax on top and makes the VAT invoice; `CreditPurchaseWebhookService` records a purchase once per Stripe payment and stops it on a refund or chargeback.

## Decision

1. **A top-up is a one-off Stripe invoice paid off-session with the saved card** (R1, option b). It is `chargeSeatInvoice`'s shape: `charge_automatically`, `auto_advance: false`, pending items excluded, then one `pay` with `off_session: true`. Automatic tax is **always on** (a free organisation has no subscription to copy it from), tax is added on top, and the invoice is the VAT receipt Stripe sends, as for the checkout. Stripe cannot place the customer for tax: nothing is charged and auto top-up turns off (decision 8). Rejected: a bare PaymentIntent (needs a separate tax calculation), the Off-Session Payments API (preview).
2. **The card is saved only by the purchase that turns it on** (R2, R11): the checkout adds `setup_future_usage: off_session` and **cards only** when the box is ticked, so SEPA, which settles in days and can be reversed for eight weeks, is never charged automatically. There is no toggle that turns it on later: one path saves the card and records consent, and nobody is charged by surprise.
3. **Unticked by default** (owner; R3 option b). The research's "ticked with the terms beside it" waited on legal; the owner chose unticked.
4. **The agreement is a row, kept for good.** Who ticked it, when, the amount, threshold, monthly limit, currency and charge, the card's brand and last four digits, the terms version and the exact wording shown (the text Stripe kept on the checkout session; without it, re-rendered only while the version is still current, else no agreement is recorded). A new agreement ends the old one (`replaced`), ordered by Stripe's time for each paid checkout, so a checkout delivered late is recorded ended and never replaces consent given after it, even consent that has since ended, nor a turn-off after it; ending one stamps when, why and by whom; no row is deleted (Visa: the agreement is kept for its whole duration).
5. **Only billable spend triggers a top-up** (R4). Billing's own pipeline already hears gateway's confirmed spend; a Strict check or a LangWatch model call queues one check per organisation (deduplicated, 10 s later so the spend row is readable), which reads the balance through ADR-250's allocation. Expiry, refunds and disputes are not spend, so a dormant organisation is never charged. Differs from the research's "crossing": a balance already under the threshold when a spend lands also tops up, because that organisation is spending now and a crossing missed during a pause would otherwise never fire.
6. **Threshold editable, prefilled $5, from $5 up to the amount** (R5). **The amount is the purchase's amount, charged again** (R6), so the consent text and the statement always show one number; bounds stay $10 to $5,000.
7. **A monthly limit is required**, prefilled at the larger of $100 and twice the amount, at least the amount and at most $50,000 (R7). A calendar month in UTC; a paid top-up counts in the month its credit lands, one still in flight counts now; manual purchases do not count; no partial top-ups. A top-up that would pass the limit is not charged and the admins get one email that month.
8. **A failed charge is never retried by us or Stripe** (R8; Visa: no new charge after a decline). A decline, short funds, an untaxable customer or a balance owed that Stripe would add on top (the card is never tried for those two, and the email and banner say so as `not_chargeable`): the invoice is voided, auto top-up turns **off**, the card is detached, one email and one ops alert. The bank asking for the cardholder (`authentication_required`): auto top-up is **paused**, the open invoice's hosted page is emailed as the pay link (recovery's pattern; an email that could not be sent is sent by the next sweep while that pause stands) and shown in a banner; paid there, the credit is recorded and auto top-up is on again (the cardholder confirmed this agreement); unpaid after 7 days, the invoice is voided and auto top-up turns off, only while that same pause stands. No answer from Stripe is not a failure: the attempt stays in flight and is driven again with the same idempotency keys (decision 9).
9. **One top-up in flight per organisation, at most five a day** (R9). An attempt is claimed by a conditional write on the agreement row (one in flight), and its id is Stripe's idempotency key, so two checks at once charge once and a retry never charges twice. Holding the slot, the check reads the balance and the limits again; a claim a racing top-up made needless is withdrawn without a charge. A claim is `claimed` until one conditional write starts it (`charging`) just before the payment request, only while its agreement is on and holds it and no other attempt of the organisation is `charging`; a turn-off or replacement that lands first, or a second read that fails, withdraws it unsent, and a claim found unstarted is withdrawn, never sent. A withdrawal is itself conditional on the attempt still being `claimed`. Every write to these rows takes one per-organisation lock first: Prisma's updateMany reads the matching ids and then updates by id, so without the lock two conditional writes could both land. Trade-off: one organisation's auto top-up writes run one at a time. An unanswered charge of a replaced or ended agreement so holds the organisation until it settles, as one of the agreement on does. The claim is released only once the purchase is recorded, the invoice voided or the agreement ended, so a balance read before the purchase lands cannot start a second charge. The sixth attempt in a UTC day is not made and ops are told. Stripe keeps an idempotency key for 24 hours, so an attempt unanswered for 23 hours is never sent again: its slot stays held, so no other top-up starts, and ops are told once to settle it by hand; a late paid webhook still records it. Trade-off: auto top-up stops for that organisation until ops act, chosen over any chance of a second charge.
10. **Turning it on needs `subscription:manage`**, the permission that buys credits (R10). Turning it off takes one click with the same permission; it detaches the card and voids an invoice still waiting for confirmation.
11. **A dispute or refund of an auto top-up turns it off** (R12), on top of ADR-250 decisions 11 and 12 for the purchase's credit.
12. **The credit is recorded on the existing path.** A paid top-up is a `CreditPurchase` written by `CreditPurchaseWebhookService`'s recorder, keyed by the Stripe invoice (in the column that keys a checkout today), so `invoice.paid` and the charge's own answer converge on one row and a pay-link payment days later is recorded the same way. It counts from when we record it and expires 12 months later (ADR-250 decision 5). Credit granted is the pre-tax amount.
13. **Emails and alerts** (R13): Stripe's invoice receipt for every top-up, as for purchases today; at most one LangWatch email for each of "auto top-up is off", "confirm this payment" and "monthly limit reached" (once a month). Ops hear each auto top-up event in Slack, as ADR-250 decision 15.
14. **`release_credits_auto_topup`** (design choice), off by default, per organisation. Off: the box is not offered, and no check charges anything; agreements are kept and resume when it is on again.
15. **Proven on paymentsim** (R14): it saves a card at Checkout, computes tax on checkouts and invoices, and pays an invoice off-session with the declines and `authentication_required` forced by `haven sim payment fault`.

## Constants

| Name                              | Value                        | Source        |
| --------------------------------- | ---------------------------- | ------------- |
| AUTO_TOP_UP_THRESHOLD_MIN_USD     | 5 (prefilled)                | R5            |
| Monthly limit prefill             | max(100, 2 x amount)         | R7            |
| AUTO_TOP_UP_MONTHLY_LIMIT_MAX_USD | 50,000                       | design choice |
| AUTO_TOP_UP_DAILY_MAX             | 5 a UTC day                  | R9            |
| AUTO_TOP_UP_CONFIRM_DAYS          | 7, then voided and off       | research flow |
| Check delay                       | 10 s, one per organisation   | design choice |
| Release flag                      | `release_credits_auto_topup` | design choice |

## Invariants

| Invariant                     | Proof                                                                                            |
| ----------------------------- | ------------------------------------------------------------------------------------------------ |
| Never charged without consent | `credit-auto-top-up.service.unit.test.ts`: no agreement, paused, off or flag off charges nothing |
| One charge per need           | two checks at once make one invoice; a replayed answer records one purchase                      |
| Tax collected                 | paymentsim integration test: the invoice total is the amount plus the country's tax              |
| Never past the limit          | a top-up that would pass the monthly limit is not charged; one email that month                  |
| No retry after a decline      | a declined attempt voids its invoice and turns auto top-up off                                   |

## Gates

| Path                                    | Reversible? | Blast radius | Gate                                                |
| --------------------------------------- | ----------- | ------------ | --------------------------------------------------- |
| Agreement and attempt tables (new only) | no          | money        | migration-safety test, human review                 |
| Off-session charge                      | no          | money        | paymentsim integration test, idempotency keys, flag |
| Add credits checkbox, Credits box       | yes         | customer     | component tests, before/after screenshots           |

## Consequences

- Positive: heavy users stop running out mid-month; every charge is taxed and receipted; consent is on file.
- Negative: two more tables; a charge path that moves money without a person present, guarded by the flag, the limit, the daily cap and one in flight.
- Follow-ups: `payment_method.automatically_updated` (a reissued card) is not read; the card shown is the one saved. A purchase in EUR tops up in EUR at the purchase's charge.

## References

- Research: auto top-up of prepaid credits, decisions R1 to R14 (Stripe: save during payment, charge later, SCA, pay an invoice, automatic tax on invoices, idempotent requests, Smart Retries; Visa stored credential framework; GDPR Recital 32).
- `enterprise/modules/billing/adrs/002-failed-payment-recovery.md` (pay link), `http.stripe-invoices.channel.ts` (`chargeSeatInvoice`).
- Spec: `enterprise/modules/billing/specs/credits-auto-top-up.feature`.

## Revisions

- v1, 2026-12-15, captain Sergio: proposed.
- v2, 2026-12-17, captain Sergio: a euro top-up charges the same number in euros as the dollars it adds, plus tax (ADR-250 v9): €25 + VAT for $25 of credits. An agreement made before keeps the charge its terms showed.
