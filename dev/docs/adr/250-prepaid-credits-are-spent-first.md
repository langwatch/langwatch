# ADR-250: Prepaid credits are spent first, for every organisation, and pay only what the bill would charge

**Date:** 2026-12-14

**Status:** Accepted

> One line: any organisation may buy **one-off prepaid credits**; each **billable** Strict PII check is paid from **credits first**, then by the **monthly bill** for usage-billed organisations, else the organisation drops to the **basic check**.

## Context

- Today Strict (the PII Redaction Model) is paid only one way: usage-billed Growth organisations pay after the fact on the monthly Stripe bill (ADR-201). A free organisation has no way to pay, and today nothing stops it from getting Strict for nothing (ledger row S1).
- The owner decided (2026-12-09, 2026-12-14): free organisations are not monthly customers, so they pay in advance; credits are a one-off Stripe Checkout payment with a VAT receipt, LangWatch keeps the balance; currency is chosen as on Plan & billing (EUR at 0.85 per USD); buying uses `subscription:manage`; turning Strict on stays an admin acceptance (#10009); one Credits box for every organisation, showing "Pay as you go" for usage-billed ones; credits are spent first.
- Industry check: OpenAI, Anthropic, Replicate and Fly.io spend prepaid credits before the card; free accounts can buy; credits last 12 months.
- Prior decisions reused: ADR-201 (the PII call is metered), ADR-213 (the PII evaluator runs on the model; its spend is priced but is not billed before acceptance), ADR-156 section 7 (a balance read from our own ledger; a failed read is "unknown", never "free"), ADR-174 (Instant Evals meter, untouched here).

## Decision

1. **Who pays is one rule, owned by billing.** `payerOf(org, at)` = `credits` when the credit balance is above $0; else `monthly_bill` when the organisation is usage-billed (`usage-billed.rules.ts`: Stripe customer plus an ACTIVE usage-priced subscription); else `none`. The rule reads billing's own plan source, never `EntitlementApi` (that would close a billing to entitlement to billing peer cycle). Rejected: deciding by `plan.free`, which reads Free for a Growth organisation whose card failed while its subscription still bills.
2. **Credits pay only billable spend.** One billable-spend read, owned by billing, is used by both the balance and the monthly report: priced `pii_redaction` spend rows inside the window the bill already uses (from the latest of acceptance, seat start and price line). Guardrail and evaluator checks the bill would not charge never draw credits. Rejected: counting all priced PII spend (a refuter showed it under-bills Strict).
3. **Allocation is per spend row, oldest purchase first.** Each billable row is paid by the oldest unexpired purchase with money left; the report bills the billable rows minus the rows credits paid. No draws table: allocation is a pure function over purchases and spend rows, ordered by (occurredAt, spend request id).
4. **A purchase counts from when we record it.** Its start is the time our webhook stores the paid checkout, never the Stripe event time back-dated. Spend before it is never credit-paid, so a total the report already sent never falls.
5. **The report keeps sending increments.** It already sends `delta = target - last reported` with an idempotency key (`report-usage-for-month.commands.ts:807-852`); credits only lower future rows, so every delta stays at or above zero.
6. **At $0** a usage-billed organisation goes on to the monthly bill with no gap; any other organisation falls back to the basic check and gets one email. Rejected: stopping traces.
7. **A failed balance read is "unknown"**: Strict routes to the basic check for non-billed organisations, and to the monthly bill for usage-billed ones. Never to free model use.
8. **Overspend within the routing cache (60 s)** goes to the bill for usage-billed organisations and is absorbed for the rest; never shown below $0.00.
9. **A lost spend write is retried**, keyed by the spend request id, before the gateway answers (closes #10462 for both payers).
10. **A disputed payment** removes that purchase's remaining credit; a dispute LangWatch wins restores it (`kept`).

## Constants

| Name                   | Value                    | Purpose                              |
| ---------------------- | ------------------------ | ------------------------------------ |
| CREDIT_MIN_USD         | 10                       | smallest purchase                    |
| CREDIT_MAX_USD         | 5000                     | largest purchase                     |
| CREDIT_EXPIRY_MONTHS   | 12                       | a purchase stops counting after this |
| CREDIT_EUR_PER_USD     | 0.85                     | $10 = €8.50, the seat ratio          |
| CREDIT_RUNNING_LOW_USD | 2                        | "running low" on screens             |
| Release flag           | `release_strict_credits` | off by default, on per organisation  |

## Invariants

| Invariant             | Meaning                                                                      | How (test anchor)                                                                                                                                                   |
| --------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Paid once             | every billable row is paid by credits or the bill, never both, never neither | report test on the refuter timeline: buy $3 Jan 1, guardrail $3 Jan 1-9, accept Jan 10, Strict $5 Jan 10-31: credits pay $3 of Strict, bill $2, guardrail untouched |
| Totals never fall     | a delta sent to Stripe is never negative                                     | report test: purchase mid-month after a sent total                                                                                                                  |
| Unknown is never free | a failed balance read never routes a non-billed organisation to the model    | routing unit test                                                                                                                                                   |
| Same answer twice     | allocation run twice gives the same rows                                     | rule unit test with tied timestamps                                                                                                                                 |

## Assumptions

| Assumption                                                | What breaks if false                     |
| --------------------------------------------------------- | ---------------------------------------- |
| Every Strict cost goes through gateway_spend              | a spend path outside it would be unpaid  |
| The bill's window rule stays the one source of "billable" | credits and bill would drift apart again |
| Purchases are few per organisation (tens)                 | allocation per read stays cheap          |

## Gates

| Path                                          | Reversible? | Blast radius     | Gate                                                                           |
| --------------------------------------------- | ----------- | ---------------- | ------------------------------------------------------------------------------ |
| CreditPurchase table (expand only)            | no          | money            | migration-safety test, human review                                            |
| Checkout and webhook (money in)               | no          | money            | paymentsim integration tests, idempotency by checkout session id, human review |
| Report subtracts credit-paid rows (money out) | no          | money            | invariant tests above, dry run on a test clock before the flag goes on         |
| Routing and gateway door                      | yes         | customer-visible | unit tests per payer, release flag                                             |
| Credits box and dialogs                       | yes         | customer-visible | component tests, mocks approved first                                          |

## Rejected alternatives

- Stripe credit grants: they apply only to metered subscription items, so free organisations (no subscription) cannot use them.
- A monthly subscription line for free organisations: the owner ruled free organisations are not monthly customers.
- A draws table: duplicates gateway_spend.
- Credits for free organisations only: replaced by the owner's "credits first, for everyone".

## Consequences

- Positive: free organisations can pay for Strict; paying organisations can prepay; the "nobody pays" gap closes on traces and on /v1/pii.
- Negative: the monthly report gains a dependency on purchases; a bug there moves money. Allocation is computed, not stored, so explaining one row means recomputing.
- Neutral: Instant Evals and API calls are not paid from credits in this phase.

## Open questions

- Auto top-up and monthly credit plans with a discount (owner, later phase).
- Self-hosted credits (phase 5).

## Revisions

- v1, 2026-12-14, captain Sergio: credits for every organisation, spent first (merry-hare). Map Revisions 1-4 folded in. Dissent recorded: the cross-vendor judge twice claimed a sum meter double-bills; answered by decision 5 (the report already sends increments).
- v1 locked, 2026-12-14, captain Sergio: accepted as written.
