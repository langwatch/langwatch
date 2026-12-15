# ADR-250: Prepaid credits are spent first, for every organisation, and pay only what the bill would charge

**Date:** 2026-12-14

**Status:** Accepted. Amends [ADR-201](./201-pii-redaction-model-call-is-metered.md) decisions 5 and 12 and its routing rationale (see decisions 1, 5 and 9 below).

**Revised 2026-12-14 (v2):** review answers folded in: the free list is checked before any payer; credits count spend from the acceptance, so an organisation with no seat and no price line draws them too; a row bigger than what is left is split; a won dispute and a refund each act only from when we record them; a failed spend write is retried a bounded number of times; owner decisions are dated and design choices are labelled. Details in Revisions.

> One line: any organisation may buy **one-off prepaid credits**; each **billable** Strict PII check is paid from **credits first**, then by the **monthly bill** for usage-billed organisations, else the organisation drops to the **basic check**. Organisations on the free list never draw credits.

## Context

- Today Strict (the PII Redaction Model) is paid only one way: usage-billed Growth organisations pay after the fact on the monthly Stripe bill (ADR-201). A free organisation has no way to pay, and nothing stops it from getting Strict for nothing once an admin accepts the price.
- Owner decisions (Sergio, 2026-12-09): free organisations are not monthly customers, so they pay in advance; credits are a one-off Stripe Checkout payment with a VAT receipt and LangWatch keeps the balance; the currency is chosen as on Plan & billing (EUR at 0.85 per USD); buying needs `subscription:manage`; turning Strict on stays an admin acceptance ([#10009](https://github.com/langwatch/langwatch/pull/10009)); a purchase is at least $10 and at most $5,000; a purchase expires 12 months after it is recorded, with no refund of what is left.
- Owner decisions (Sergio, 2026-12-14): credits are for every organisation and are spent first; one Credits box for every organisation, showing "Pay as you go" for usage-billed ones.
- Industry practice (OpenAI, Anthropic, Replicate, Fly.io): prepaid credits are spent before the card, free accounts can buy, credits last 12 months.
- Prior decisions reused: ADR-201 (the PII call is metered; the free list), ADR-213 (the PII evaluator runs on the model; its spend is priced but not billed before acceptance), ADR-174 (the usage-billed rule and the Instant Evals meter, untouched here).

## Decision

1. **The free list comes first.** An organisation on `release_pii_redaction_model_free` stays on the model at price zero, on any plan, with no end date (ADR-201 decisions 7 and 14, ADR-213). Its calls are recorded unpriced, so they never draw credits and never reach the bill. Trace and evaluator routing read the free list before anything else; the `/v1/pii` door reads it before any payer, after the price acceptance it already asked for (`specs/ai-gateway/pii-endpoints.feature`, unchanged here).
2. **Who pays is one rule, owned by billing.** For every other organisation, `payerOf(org, at)` = `credits` when the credit balance is above $0; else `monthly_bill` when the organisation is usage-billed (`usage-billed.rules.ts`: Stripe customer plus an active usage-priced subscription) and its subscription carries a PII price line already added (`isLinePayableAt`, the line the monthly report reads, ADR-201 decision 15); else `none`, so a usage-billed organisation with no payable PII line falls back to the basic check at $0 credits (owner, 2026-12-14). A line that cannot be read counts as there, as a failed balance read does (decision 8). The rule reads billing's own plan source, never `EntitlementApi` (that would close a billing to entitlement to billing peer cycle). Rejected: deciding by `plan.free`, which reads Free for a Growth organisation whose card failed while its subscription still bills. Routing now reads this payer; ADR-201's "routing reads the flag and the level, never the subscription" holds only while `release_strict_credits` is off for the organisation.
3. **Credits pay billable spend from the acceptance, for every organisation.** One billable-spend read, owned by billing, is used by both the balance and the monthly report: priced `pii_redaction` spend rows, whichever path recorded them (trace masking, a guardrail or evaluator check, a `/v1/pii` call) from the moment an organisation admin accepted the Strict price. That start does not depend on a subscription: a free organisation (no seat, no price line) draws credits from its acceptance. Spend before the acceptance is never credit-paid (ADR-213). The monthly bill keeps its own window (the latest of acceptance, seat start and price line, ADR-201 decision 15) and bills that window's billable rows minus the part credits paid.
4. **Allocation is per amount, oldest purchase first, over every row a live purchase could have paid.** Rows in (occurredAt, spend request id) order each take from the oldest usable purchase with money left, then the next. A row bigger than what is left is split: credits pay what is left, and the remainder goes to the bill for a usage-billed organisation and is absorbed for the rest (decision 9). No draws table: allocation is a pure function over purchases and spend rows, and every read starts at the oldest purchase still alive in the window it asks about (walking back through older purchases alive at that start), so credit used in an earlier month is never spent again. The spend is read from ClickHouse as one sum per stretch between the times allocation can change (each purchase's start, expiry, dispute, win and refund, and the window's edges), never row by row: inside a stretch the usable purchases stay the same, so a sum pays out exactly as its rows would one by one, and a read returns at most five sums per purchase plus three, however much was spent.
5. **A purchase counts from when we record it.** Its start is the time our webhook stores the paid checkout, never the Stripe event time back-dated. Spend before it is never credit-paid, so a total the report already sent never falls.
6. **The report keeps sending increments.** It already sends `delta = target - last reported` with an idempotency key (`report-usage-for-month.commands.ts`); credits only lower future rows, and the PII total is floored at what was already sent in any window, so every delta stays at or above zero. This amends ADR-201 decision 12: the meter reports the whole billable total minus the part credits paid.
7. **At $0** a usage-billed organisation goes on to the monthly bill with no gap; any other organisation falls back to the basic check for traces and is refused with `pii_credits_required` (402) on `/v1/pii`, and gets one email per newest purchase, worded "no prepaid credits left" because the balance may have been used, expired or stopped. Routing asks billing for that email when it finds nobody paying; reading the payer (a staff usage page, the Credits box) never sends it. Rejected: stopping traces.
8. **A failed balance read is "unknown", never free** (this ADR's own decision): Strict routes to the basic check for non-billed organisations, and to the monthly bill for usage-billed ones; `/v1/pii` refuses with a retry. Never to free model use.
9. **Overspend within the routing cache (60 s)** (design choice): spend after credits run out but before the cached payer refreshes goes to the bill for usage-billed organisations and is absorbed by LangWatch for the rest; the balance is never shown below $0.00.
10. **A failed spend write is retried, then logged** (owner, 2026-12-14, closing the choice on [#10462](https://github.com/langwatch/langwatch/issues/10462) for PII spend). A priced PII fact is written up to three times under the same spend request id, each attempt abandoned after 500 ms, waiting 100 ms and then 200 ms between them (about 1.8 s at most), so a write that did land, even late, is still one row. When all three fail the fact is logged at error with its amounts and the redaction is still returned, on traces and on `/v1/pii` alike: recording never blocks beyond those retries. This amends ADR-201 decision 5. Instant Evals judge spend (ADR-174 decision 8) is unchanged and still writes once.
11. **A disputed payment** (design choice) stops that purchase's remaining credit from the time we record a chargeback (`needs_response`, `under_review` or `lost`). An inquiry (`warning_needs_response`, `warning_under_review`) takes no money back, so it stops nothing; one that closes as `warning_closed` never stopped the credit, and one that escalates stops it from when we record the escalation (`charge.dispute.updated` or `charge.dispute.funds_withdrawn`). This is the customer-safe reading: credit is never stopped for a payment LangWatch still holds. A dispute LangWatch wins restores the credit only for spend after the time we record the win, as if the remaining credit were a new purchase starting then: rows in the dispute period stay with whoever paid them, so a month already sent never falls. A lost dispute keeps it stopped.
12. **Any refund, partial or full, stops the purchase's remaining credit** from the time we record `charge.refunded`. Spend it paid before the refund stays paid.
13. **A refund or chargeback Stripe sends before the purchase is recorded is not lost.** Each delivery of the paid checkout reads the payment at Stripe (its refund and its disputes' statuses) and stamps what it finds at our clock, set once; a read that fails answers an error, so Stripe delivers the checkout again. Rejected: answering an error to an unmatched `charge.refunded` or `charge.dispute.*` so Stripe retries it, because a dispute does not say which payments bought credits, and every subscription dispute would then be retried for days.
14. **A failed payment records nothing and tells ops** (design choice, 2026-12-15). A declined card, short funds or a delayed payment that fails (`payment_intent.payment_failed`, `checkout.session.async_payment_failed`) records no purchase. The customer sees Stripe's own reason on the checkout page and "Checkout cancelled. Nothing was charged." on return; back from a delayed method, once the 30 s wait ends the Credits box says the payment is not confirmed yet and that a failure adds nothing and charges nothing. A delayed payment that fails days later is not shown in the product (follow-up).
15. **Ops hear of every credits payment event in Slack** (design choice, 2026-12-15): purchase recorded, payment failed, dispute opened, won or lost, refund, and an amount or currency Stripe took that the checkout did not ask (recorded as no purchase, for a person to settle). One alert per change: a replay that stamps nothing posts nothing, except a lost dispute, which posts on each delivery. A failed post never fails the webhook.
16. **Stripe's events may come in any order or twice** (design choice, 2026-12-15). A won dispute seen before its opening is stamped as a dispute of no length, so the later opening stops nothing (customer-safe: LangWatch kept the money). The paid checkout reads the payment's standing before it records the purchase, so credit is never spendable while a refund or chargeback may be unseen; a won dispute it reads is written with the purchase as a dispute of no length, so a late opening stops nothing. It reads the standing again after the write and stamps what it finds at our clock then: a refund, chargeback or win that landed while the purchase was being written found no row, and is not lost. Spend in that moment stays credit-paid, as before any refund (decision 12): a stamp is never back-dated (customer-safe: no check already paid is billed again). An event type billing does not handle is answered ok and changes nothing.
17. **Turning `release_strict_credits` off stops selling and routing, not credit already bought** (design choice, 2026-12-15). The monthly report still subtracts what a purchase pays, so an organisation that bought credits is never billed for the same check twice.

## Constants

| Name                   | Value                    | Purpose                              | Source            |
| ---------------------- | ------------------------ | ------------------------------------ | ----------------- |
| CREDIT_MIN_USD         | 10                       | smallest purchase                    | owner, 2026-12-09 |
| CREDIT_MAX_USD         | 5000                     | largest purchase                     | owner, 2026-12-09 |
| CREDIT_EXPIRY_MONTHS   | 12                       | a purchase stops counting after this | owner, 2026-12-09 |
| CREDIT_EUR_PER_USD     | 0.85                     | $10 = €8.50, the seat ratio          | owner, 2026-12-09 |
| CREDIT_RUNNING_LOW_USD | 2                        | "running low" on screens             | design choice     |
| Release flag           | `release_strict_credits` | off by default, on per organisation  | design choice     |

## Invariants

| Invariant             | Meaning                                                                                                                                   | How (test anchor)                                                                                                                                                                                                              |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Paid once             | every billable amount is paid by credits or the bill, never both; for a non-billed organisation the part credits cannot cover is absorbed | `report-usage-for-month.credits.unit.test.ts`: buy $3 Jan 1, guardrail $3 Jan 1-9, accept Jan 10, Strict $5 Jan 10-31: credits pay $3 of Strict, bill $2, guardrail untouched; split in `credit-allocation.rules.unit.test.ts` |
| Totals never fall     | a delta sent to Stripe is never negative                                                                                                  | report test: purchase mid-month after a sent total; balance test: dispute in January, won in February                                                                                                                          |
| Free list first       | a free-listed organisation reaches the model at price zero with no credits and no subscription                                            | `pii-redaction-model-routing.credits.unit.test.ts`, `data-privacy-strict-from-credits.unit.test.ts`                                                                                                                            |
| Unknown is never free | a failed balance read never routes a non-billed organisation to the model                                                                 | routing unit test                                                                                                                                                                                                              |
| Same answer twice     | allocation run twice gives the same amounts                                                                                               | rule unit test with tied timestamps                                                                                                                                                                                            |

## Assumptions

| Assumption                                                   | What breaks if false                                         |
| ------------------------------------------------------------ | ------------------------------------------------------------ |
| Every Strict cost goes through gateway_spend                 | a spend path outside it would be unpaid                      |
| The acceptance stays the one start of "billable" for credits | credits and bill would drift apart again                     |
| Purchases are few per organisation (tens)                    | allocation per read stays cheap (sums per stretch, not rows) |

## Gates

| Path                                             | Reversible? | Blast radius     | Gate                                                                           |
| ------------------------------------------------ | ----------- | ---------------- | ------------------------------------------------------------------------------ |
| CreditPurchase table (expand only)               | no          | money            | migration-safety test, human review                                            |
| Checkout and webhook (money in)                  | no          | money            | paymentsim integration tests, idempotency by checkout session id, human review |
| Report subtracts credit-paid amounts (money out) | no          | money            | invariant tests above, dry run on a test clock before the flag goes on         |
| Routing and gateway door                         | yes         | customer-visible | unit tests per payer, release flag                                             |
| Credits box and dialogs                          | yes         | customer-visible | component tests, mocks approved first                                          |

## Rejected alternatives

- Stripe credit grants: they apply only to metered subscription items, so free organisations (no subscription) cannot use them.
- A monthly subscription line for free organisations: the owner ruled free organisations are not monthly customers.
- A draws table: duplicates gateway_spend.
- Credits for free organisations only: replaced by the owner's "credits first, for everyone".
- A credits window tied to the bill's window: a free organisation has no seat or price line, so it would never draw credits and would stay on the model for free.

## Consequences

- Positive: free organisations can pay for Strict; paying organisations can prepay; the "nobody pays" gap closes on traces and on `/v1/pii`.
- Negative: the monthly report gains a dependency on purchases; a bug there moves money. Allocation is computed, not stored, so explaining one row means recomputing. A usage-billed organisation that accepted before its price line existed spends credits on rows from the acceptance, which the bill alone would not have charged.
- Neutral: Instant Evals are not paid from credits in this phase.

## Open questions

- Auto top-up and monthly credit plans with a discount (owner, later phase).
- Self-hosted credits (phase 5).
- Rollout: the Stripe webhook endpoint must also send `charge.dispute.updated` and `charge.dispute.funds_withdrawn`, or an inquiry that escalates is never stopped (decision 11); and `payment_intent.payment_failed`, `checkout.session.async_payment_succeeded` and `checkout.session.async_payment_failed`, or a delayed payment is never recorded and a failed one never reaches ops (decisions 14 and 15). Owner.
- A second chargeback on a payment whose first dispute was won is not stamped: dispute identity is not stored (follow-up).
- Allocation reads spend back through overlapping purchases; past `gateway_spend`'s 13-month retention an old draw is forgotten, which overstates what is left in the customer's favour (follow-up: a stored consumed amount per purchase).

## References

- [ADR-201](./201-pii-redaction-model-call-is-metered.md): the PII call is metered; the free list; the price line window.
- [ADR-213](./213-the-pii-evaluator-runs-on-the-pii-redaction-model.md): the PII evaluator runs on the model.
- [ADR-156](./156-connected-self-hosted.md) section 7: a balance a customer sees is read from LangWatch's own ledger.
- [ADR-174](./174-instant-evals-judge-call-is-metered.md): the usage-billed rule; Instant Evals spend recording (decision 8, unchanged).
- [#10009](https://github.com/langwatch/langwatch/pull/10009): Strict is billed only after an organisation admin accepts the price.
- [#10462](https://github.com/langwatch/langwatch/issues/10462): a spend write that fails is logged, not thrown.
- Specs: `enterprise/modules/billing/specs/credits.feature`, `modules/data-privacy/specs/strict-from-credits.feature`.

## Revisions

- v1, 2026-12-14, captain Sergio: credits for every organisation, spent first. A sum meter was argued to double-bill; answered by decision 6 (the report already sends increments).
- v1 locked, 2026-12-14, captain Sergio: accepted as written.
- v2, 2026-12-14, captain Sergio: review answers. Decision 1 added (the free list comes first and never draws credits). Decision 3 (was 2): credits count from the acceptance for every organisation, independent of seat and price line; the bill keeps its own window; `/v1/pii` spend is credit-paid (the v1 Consequences line excluding API calls was wrong). Decision 4 (was 3): allocation splits a row by amount and reads back to the oldest live purchase, so earlier months' use is never spent twice. Decision 6 and decision 10 record that they amend ADR-201 decisions 12 and 5; decision 10 bounds the retry (three writes, about 300 ms, then logged) and leaves ADR-174 decision 8 unchanged. Decision 8: "unknown is never free" is this ADR's own decision, not ADR-156's. Decision 11: a won dispute restores credit only for spend after the win. Decision 12 added: any refund stops the remaining credit. Owner decisions dated; running-low, the release flag, overspend and dispute handling labelled design choices. Internal labels removed; References added.
- v3, 2026-12-14, captain Sergio: review answers on the code. Decision 1: the `/v1/pii` door keeps its acceptance check first; the free list comes before any payer. Decision 4: spend is summed per stretch in ClickHouse, so a read is bounded by purchases, not by rows. Decision 7: the email says no credits are left, and only routing asks for it. Decision 11: an inquiry stops nothing unless it escalates (customer-safe). Decision 13 added: a refund or chargeback sent before the purchase is recorded is read back from Stripe when it is.
- v4, 2026-12-15, captain Sergio: review and edge-case answers. Decision 2: a usage-billed organisation with no payable PII price line falls back to the basic check at $0 credits (owner, 2026-12-14); an unreadable line counts as there. Decision 10: each spend write attempt is bounded at 500 ms. Decisions 14 to 17 added: failed payments, Slack alerts, events out of order or twice, and the release flag off. The open question on the price line is closed.
- v5, 2026-12-15, captain Sergio: review answers on two races. Decision 16: a won dispute Stripe reports before the purchase is recorded is written with it as a dispute of no length, so a late opening stops nothing; the paid checkout reads the standing again after the write, so a refund, chargeback or win that lands while the purchase is written is stamped at our clock then, never back-dated (customer-safe).
