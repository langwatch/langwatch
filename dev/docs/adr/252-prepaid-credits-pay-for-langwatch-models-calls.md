# ADR-252: Prepaid credits pay for API calls to LangWatch models

**Date:** 2026-12-15

**Status:** Proposed. Extends [ADR-250](./250-prepaid-credits-are-spent-first.md) from Strict PII checks to API calls on LangWatch models; changes [ADR-174](./174-instant-evals-judge-call-is-metered.md) decision 12 for those calls only.

> One line: a System One or Decisions call on a `langwatch/*` model is paid from the **same prepaid credits** as Strict, then by the **monthly bill** for usage-billed organisations; anyone else is refused with **402 `credits_required`** (never bought) or **402 `credits_exhausted`** (bought, none left). The $1 Instant Evals free allowance is never drawn by an API call.

## Context

- Phase 2 of the LangWatch Models plan (owner, Sergio): the credits of ADR-250 should pay for customers' API calls to LangWatch models, with one balance and no second ledger.
- Today a model call goes gateway → models door (`modules/gateway`, `langwatch-models-door.service.ts`) → the metered Instant Evals judge, which admits it under the organisation's $1 free allowance (ADR-174 decision 12) and records it as `instant_eval` spend. A usage-billed organisation pays it on the Instant Evals meter; anyone else gets it free until the dollar is spent, and the dollar is shared with in-platform Instant Evals.
- ADR-250 covers Strict only. It leaves open who pays for model calls, how one balance splits between two meters, and what the gateway answers when nobody pays. This ADR records those choices.

## Decision

1. **One balance.** The balance is credit purchases minus everything they paid: billable `pii_redaction` rows from the Strict acceptance (ADR-250 decision 3) and `langwatch_models` rows from the purchase, with no acceptance needed. Allocation is ADR-250's: oldest purchase first, a row bigger than what is left split, sums per stretch.
2. **Who pays for a model call** is billing's rule, `getModelCallPayer`: `credits` while the balance is above $0; else `monthly_bill` when the organisation is usage-billed (no price line is asked: usage-billed organisations were never capped for these calls); else `none`, with whether the organisation ever bought credits. A balance that cannot be read is `unknown` (`monthly_bill` when usage-billed). Off LangWatch Cloud the answer is `licence`, and no balance is read.
3. **The door asks before the judge.** With `release_model_credits` on for the organisation, the models door asks billing who pays before a System One or Decisions call reaches the judge. `none` refuses with 402 `credits_required` (no purchase ever) or 402 `credits_exhausted` (purchased, nothing usable: spent, expired, refunded or disputed). `unknown` refuses with 503 `hosted_service_unavailable` and a retry: never free, never charged (ADR-250 decision 8). Nothing is charged on any refusal.
4. **The gateway owns the two codes.** `credits_required` and `credits_exhausted` sit next to `budget_exceeded` in `services/aigateway/domain/errors.go`, at 402, counted as the customer's to fix. The gateway turns the door's refusal into its own answer with the tip to buy credits on Plan & billing, so every client reads the same envelope as a budget refusal.
5. **A paid call is recorded as `langwatch_models`, never `instant_eval`.** The judge skips the free allowance for it and marks its priced fact; gateway writes the ledger row under request type `langwatch_models`, and the judge's own allowance total ignores it. So an API call never draws the $1, and in-platform Instant Evals never lose it to API calls.
6. **The monthly bill charges only what credits did not pay.** The Instant Evals meter (`langwatch_instant_eval_usd`, no new Stripe meter) reports `instant_eval` spend plus `langwatch_models` spend minus the part credits paid, in the meter's own window; the Strict meter subtracts only what credits paid of Strict. A confirmed `langwatch_models` row dispatches the month's report like the other metered types. The Instant Evals meter keeps its own correction rule (a lower corrected total is sent, which only ever favours the customer); credits cannot lower a sent total, since a purchase pays only rows after it is recorded (ADR-250 decision 5).
7. **Caching** (design choice): a paying answer (`credits`, `monthly_bill`, `licence`) is kept a minute per organisation, like Strict routing; a refusal is kept ten seconds, so a purchase is honoured within seconds and a refused caller cannot make billing read ClickHouse on every call. Spend inside the paying minute after the balance reaches $0 goes to the bill for usage-billed organisations and is absorbed by LangWatch for the rest (ADR-250 decision 9); the balance never shows below $0.00.
8. **`release_model_credits` is on by default**, self-hosted included (design choice, owner's plan). Off for an organisation, a model call is admitted, priced and billed exactly as before: it draws the free allowance and is recorded as `instant_eval`. On a self-hosted install billing answers `licence`, so the door goes on to the judge as before; the judge serves LangWatch models on Cloud only today.
9. **PII calls are unchanged.** `/v1/pii/*` keeps its Strict payer and `pii_credits_required` (ADR-250 decision 7); the model call payer is never asked for them.

## Split between the two meters within one stretch

Credits are allocated over sums per stretch (ADR-250 decision 4), one sum per request type. Where credits run out inside a stretch holding both Strict and model-call spend, the sum whose first row is older is paid first. The total credits paid is exact; which meter bills the remainder may differ from a row-by-row walk by at most that one stretch. Both meters bill the same dollars, so the invoice total is the same either way.

## Constants

| Name               | Value                   | Purpose                                      | Source        |
| ------------------ | ----------------------- | -------------------------------------------- | ------------- |
| Release flag       | `release_model_credits` | on by default; off is today's behaviour      | owner's plan  |
| Request type       | `langwatch_models`      | a model call's ledger row                    | design choice |
| Paying answer kept | 60 s                    | billing asked once a minute per organisation | ADR-250 d9    |
| Refusal kept       | 10 s                    | a purchase is honoured within seconds        | design choice |

## Consequences

- Positive: free organisations can pay for LangWatch models with the credits they already buy for Strict; the $1 allowance stays for in-platform Instant Evals.
- Negative: with the flag on by default, a free organisation that used its dollar on API calls is now refused until it buys credits; one that had not used it is refused too (the dollar never paid for API calls in this design). The rows of a rolling deploy's old worker carry no mark, so a model call priced by an old worker in that window is recorded as `instant_eval` as before.
- Neutral: no new table, no new Stripe meter. Instant Evals run inside the platform are still not paid from credits.

## Open questions

- Self-hosted model calls through Connect, paid by the licence organisation's Cloud credits (ADR-250 phase 5).
- A running-low notice for model calls (the Strict "credits ran out" email is not sent for them).

## References

- [ADR-250](./250-prepaid-credits-are-spent-first.md): credits are spent first; allocation; overspend; unknown is never free.
- [ADR-174](./174-instant-evals-judge-call-is-metered.md): the judge call is metered; the $1 allowance; the Instant Evals meter.
- Specs: `enterprise/modules/billing/specs/model-credits.feature`, `specs/ai-gateway/credits-required.feature`, `specs/ai-gateway/credits-exhausted.feature`.
