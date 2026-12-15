# ADR-252: Prepaid credits pay for API calls to LangWatch models

**Date:** 2026-12-15

**Status:** Proposed. Extends [ADR-250](./250-prepaid-credits-are-spent-first.md) from Strict PII checks to API calls on LangWatch models; changes [ADR-174](./174-instant-evals-judge-call-is-metered.md) decision 12 for those calls only.

**Revised 2026-12-15 (v2):** `release_model_credits` is off by default until launch, and buying credits and the Credits box open when either `release_strict_credits` or `release_model_credits` is on, so nobody is refused for credits they cannot buy (decisions 8 and 10). A failed purchases read follows the failed balance rule (decision 2). Details in Revisions.

**Revised 2026-12-15 (v3):** meters share one allocation whatever their windows; the payer read counts against the call's deadline; an unreadable flag row reads off. Details in Revisions.

**Revised 2026-12-15 (v4):** one shared balance again: any purchase pays for both Strict checks and model calls, and each use's release flag is read when it is routed, never stored on a purchase. Spend is allocated day by day in time order across both meters. Details in Revisions.

> One line: a System One or Decisions call on a `langwatch/*` model is paid from the **same prepaid credits** as Strict, then by the **monthly bill** for usage-billed organisations; anyone else is refused with **402 `credits_required`** (never bought) or **402 `credits_exhausted`** (bought, none left). The $1 Instant Evals free allowance is never drawn by an API call.

## Context

- Phase 2 of the LangWatch Models plan (owner, Sergio): the credits of ADR-250 should pay for customers' API calls to LangWatch models, with one balance and no second ledger.
- Today a model call goes gateway → models door (`modules/gateway`, `langwatch-models-door.service.ts`) → the metered Instant Evals judge, which admits it under the organisation's $1 free allowance (ADR-174 decision 12) and records it as `instant_eval` spend. A usage-billed organisation pays it on the Instant Evals meter; anyone else gets it free until the dollar is spent, and the dollar is shared with in-platform Instant Evals.
- ADR-250 covers Strict only. It leaves open who pays for model calls, how one balance splits between two meters, and what the gateway answers when nobody pays. This ADR records those choices.

## Decision

1. **One balance.** The balance is credit purchases minus everything they paid: billable `pii_redaction` rows from the Strict acceptance (ADR-250 decision 3) and `langwatch_models` rows from the purchase, with no acceptance needed. Allocation is ADR-250's: oldest purchase first, a row bigger than what is left split, sums per stretch and UTC day. Any purchase pays for both uses; which uses may draw it is each use's release flag at routing time (decision 10), never a mark on the purchase.
2. **Who pays for a model call** is billing's rule, `getModelCallPayer`: `credits` while the balance is above $0; else `monthly_bill` when the organisation is usage-billed (no price line is asked: usage-billed organisations were never capped for these calls); else `none`, with whether the organisation ever bought credits. A balance or purchases list that cannot be read is `unknown` (`monthly_bill` when usage-billed), never an error. Off LangWatch Cloud the answer is `licence`, and no balance is read.
3. **The door asks before the judge.** With `release_model_credits` on for the organisation, the models door asks billing who pays before a System One or Decisions call reaches the judge. `none` refuses with 402 `credits_required` (no purchase ever) or 402 `credits_exhausted` (purchased, nothing usable: spent, expired, refunded or disputed). `unknown` refuses with 503 `hosted_service_unavailable` and a retry: never free, never charged (ADR-250 decision 8). Nothing is charged on any refusal. The payer read and the judge share one 75 s deadline from the call's arrival, under the gateway's 90 s wait: a payer read still out at the deadline is `unknown`, and the judge gets only what is left.
4. **The gateway owns the two codes.** `credits_required` and `credits_exhausted` sit next to `budget_exceeded` in `services/aigateway/domain/errors.go`, at 402, counted as the customer's to fix. The gateway turns the door's refusal into its own answer with the tip to buy credits on Plan & billing, so every client reads the same envelope as a budget refusal.
5. **A paid call is recorded as `langwatch_models`, never `instant_eval`.** The judge skips the free allowance for it and marks its priced fact; gateway writes the ledger row under request type `langwatch_models`, and the judge's own allowance total ignores it. So an API call never draws the $1, and in-platform Instant Evals never lose it to API calls.
6. **The monthly bill charges only what credits did not pay.** The Instant Evals meter (`langwatch_instant_eval_usd`, no new Stripe meter) reports `instant_eval` spend plus `langwatch_models` spend minus the part credits paid, in the meter's own window; the Strict meter subtracts only what credits paid of Strict. A confirmed `langwatch_models` row dispatches the month's report like the other metered types. The Instant Evals meter keeps its own correction rule (a lower corrected total is sent, which only ever favours the customer); credits cannot lower a sent total, since a purchase pays only rows after it is recorded (ADR-250 decision 5).
7. **Caching** (design choice): a paying answer (`credits`, `monthly_bill`, `licence`) is kept a minute per organisation, like Strict routing; a refusal is kept ten seconds, so a purchase is honoured within seconds and a refused caller cannot make billing read ClickHouse on every call. Spend inside the paying minute after the balance reaches $0 goes to the bill for usage-billed organisations and is absorbed by LangWatch for the rest (ADR-250 decision 9); the balance never shows below $0.00.
8. **`release_model_credits` is off by default until launch**, self-hosted included (revised 2026-12-15, review: on by default refused every organisation not usage-billed while nobody could buy credits). It is turned on per organisation through an operator rule, then by default at launch. Off for an organisation, a model call is admitted, priced and billed exactly as before: it draws the free allowance and is recorded as `instant_eval`. A flag row that cannot be read reads as the flag's default (off until launch), as every release flag does: today's path, kept a minute, never a refusal, since refusing would 503 every organisation with the flag off. On a self-hosted install billing answers `licence`, so the door goes on to the judge as before; the judge serves LangWatch models on Cloud only today.
9. **PII calls are unchanged.** `/v1/pii/*` keeps its Strict payer and `pii_credits_required` (ADR-250 decision 7); the model call payer is never asked for them.
10. **Nobody is refused for credits they cannot buy** (2026-12-15, review). Buying credits and the Credits box on Plan & billing open on LangWatch Cloud when either `release_strict_credits` or `release_model_credits` is on for the organisation: billing's one release read (`CreditReleaseService`) and the browser's gate ask both. This amends ADR-250's "off, nothing is sold" to "both off, nothing is sold"; Each use reads its own flag when it is routed: Strict routing asks credits only while `release_strict_credits` is on, and a model call draws them only while `release_model_credits` is on (off, it is recorded as `instant_eval`, which credits never pay). Any purchase pays either use while that use's flag is on. The monthly report reads no flag (ADR-250 decision 17). The box promises only the uses whose flag is on.

## Split between the two meters

Credits are allocated over sums per stretch and UTC day (ADR-250 decision 4), one sum per request type. Stretches are bounded only by purchase times (bought, expired, disputed, kept, refunded), never by the window asking: a read cut at a meter's window start is summed back into its stretch-day, allocated once, and its credit goes to its cut sums oldest first. So the Instant Evals and Strict meters, whose windows start at their own price lines, split the same credit. Both meters' day sums are allocated in time order, oldest spend first, so a later day never moves credit an earlier day was counted with, in this month's report or an earlier one. Where credits run out inside one UTC day holding both Strict and model-call spend, the sum whose first row is older is paid first. The total credits paid is exact; which meter bills the remainder may differ from a row-by-row walk by at most that one day. Trade-off: the spend read answers up to one sum per day per stretch instead of one per stretch, a few hundred rows a year, still never one per request.

## Constants

| Name               | Value                   | Purpose                                               | Source             |
| ------------------ | ----------------------- | ----------------------------------------------------- | ------------------ |
| Release flag       | `release_model_credits` | off by default until launch; off is today's behaviour | review, 2026-12-15 |
| Request type       | `langwatch_models`      | a model call's ledger row                             | design choice      |
| Paying answer kept | 60 s                    | billing asked once a minute per organisation          | ADR-250 d9         |
| Refusal kept       | 10 s                    | a purchase is honoured within seconds                 | design choice      |

## Consequences

- Positive: free organisations can pay for LangWatch models with the credits they already buy for Strict; the $1 allowance stays for in-platform Instant Evals.
- Negative: once the flag is on for an organisation (by default at launch), a free organisation that used its dollar on API calls is now refused until it buys credits; one that had not used it is refused too (the dollar never paid for API calls in this design). The rows of a rolling deploy's old worker carry no mark, so a model call priced by an old worker in that window is recorded as `instant_eval` as before.
- Neutral: no new table, no new Stripe meter. Instant Evals run inside the platform are still not paid from credits.

## Open questions

- Self-hosted model calls through Connect, paid by the licence organisation's Cloud credits (ADR-250 phase 5).
- A running-low notice for model calls (the Strict "credits ran out" email is not sent for them).

## References

- [ADR-250](./250-prepaid-credits-are-spent-first.md): credits are spent first; allocation; overspend; unknown is never free.
- [ADR-174](./174-instant-evals-judge-call-is-metered.md): the judge call is metered; the $1 allowance; the Instant Evals meter.
- Specs: `enterprise/modules/billing/specs/model-credits.feature`, `specs/ai-gateway/credits-required.feature`, `specs/ai-gateway/credits-exhausted.feature`.

## Revisions

- v1, 2026-12-15, captain Sergio: credits pay for API calls to LangWatch models, `release_model_credits` on by default.
- v2, 2026-12-15, captain Sergio: review answers. Decision 8: `release_model_credits` is off by default until launch (on by default refused every organisation not usage-billed while credits were sold only under `release_strict_credits`, off by default). Decision 10 added: buying and the Credits box open with either release flag on. Decision 2: a failed purchases read answers as a failed balance read does (`monthly_bill` or `unknown`), never a 503 from the read itself.
- v3, 2026-12-15, captain Sergio: review answers, each the safest for the customer. Decisions 1 and 10: a purchase records whether Strict checks may draw it (release_strict_credits on at checkout; absent on an earlier checkout reads yes, since only Strict was sold then), so credits bought for model calls never pay checks the organisation was not billed for. Split section: allocation stretches no longer depend on the meter's window, so two meters never take the same credit twice nor leave paid credit unsubtracted. Decision 3: one deadline covers the payer read and the judge. Decision 8: an unreadable flag row reads off, not a refusal. The Credits box promises only released uses. Same day, second review round: allocation stretches also stop at each UTC month start, so a later month's report never moves credit an earlier month counted. The purchase mark is withdrawn in v4.
- v4, 2026-12-15, captain Sergio: one shared balance, as v1 had it. The v3 purchase mark (`CreditPurchase.paysStrict`) is removed before it shipped: any purchased credit pays for both Strict checks and model calls, oldest purchase first, spent before the monthly bill. The rule it stood for is the switch, read when a use is routed: Strict routing draws credits only while `release_strict_credits` is on, a model call only while `release_model_credits` is on, and any purchase pays either use while its switch is on (decision 10); the monthly report still reads no flag (ADR-250 decision 17). Split section: both meters' spend is allocated day by day in time order, oldest spend first, so a later model call never takes back credit an earlier Strict check was paid with. v3's one split across both meters and every month, and its unreadable flag reading off, stay.
