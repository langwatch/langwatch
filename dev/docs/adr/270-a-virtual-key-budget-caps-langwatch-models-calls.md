# ADR-270: A virtual key's budget caps its LangWatch models calls; the organisation's payer pays

**Date:** 2026-12-21

**Status:** Accepted (owner, 2026-12-21). Extends [ADR-252](./252-prepaid-credits-pay-for-langwatch-models-calls.md) to calls made with a gateway virtual key; keeps [ADR-250](./250-prepaid-credits-are-spent-first.md)'s one balance per organisation.

> One line: a virtual key with **LangWatch models switched on** may call `langwatch/*` models on System One and Decisions; the **organisation's payer** (credits, monthly bill or licence) pays, exactly as for a LangWatch API key; the key's own **budget is only a cap**, charged by every call's price and refusing with **402 `budget_exceeded`** once spent. The switch is **off by default**.

## Context

- Teams split and cap spend per app with gateway virtual keys. LangWatch models refuse them today: only a LangWatch API key may call them (`services/aigateway/app/langwatch_models.go`, `refuseHostedModelsCall`). The reason lived only in specs ("a key made for something else can never run up paid model calls", `specs/ai-gateway/langwatch-models-api-key-door.feature`), never in an ADR.
- Who pays a models call is decided per organisation (ADR-252 decision 2). A key's budget is a gateway budget: checked before a call (`services/aigateway/app/hosted_services.go`, `refuseOverBudget`) and charged by any spend row that names the key (`GatewayPricedSpend.virtualKeyId`).
- The judge's spend row names no key today: the models door drops the envelope's `virtual_key_id` before the judge call. A LangWatch API key needs none: its managed key is product-managed and cannot carry a budget of its own, so its project, team and organisation budgets cap it, and the spend row already names those (issue #10846).

## Options for who pays (decision 1)

|                             | A. The key's budget is a cap; the organisation's payer pays (recommended) | B. The key's budget is the payer                                                                                             |
| --------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Who is charged              | Credits first, then the monthly bill or licence, as for any models call   | The key's budget is a balance the call draws down; nothing else pays                                                         |
| Balances                    | One per organisation (ADR-250 holds)                                      | One per key plus the organisation's: two places money lives                                                                  |
| Invoices and VAT            | Unchanged: credits and the monthly bill already collect tax               | A key budget is a number an admin types, not money paid: needs its own purchase, receipt and tax, or calls are free up to it |
| Code                        | Carry the key id to the spend row; admit the key in the gateway           | A new payer kind, a new ledger, refunds and expiry per key                                                                   |
| What the key's budget means | The same as for any other provider: a spending limit                      | Something different for LangWatch models only                                                                                |

**Chosen: A** (owner, 2026-12-21). It keeps one balance, needs no new money flow, and a key's budget means the same thing for every model. B would make a typed-in limit act as prepaid money, which is either free usage or a second billing system.

## Decision

1. **The organisation's payer pays** (option A, owner's decision 2026-12-21, recorded on issue #10830). A virtual key's models call asks the same payer as a LangWatch API key's: `credits`, `monthly_bill` or `licence`, else 402 `credits_required` or `credits_exhausted` (ADR-252 decisions 2 and 3). Nothing about allocation, meters or the balance changes.
2. **The key's budget is a cap, charged by the price.** The door passes the envelope's `virtual_key_id` to the judge, the judge's priced fact carries it, and the spend row names the key, so every budget scoped to the key and not limited to one provider rises by the call's price (the customer price, never our cost); a provider-limited budget neither counts nor blocks these calls, as hosted spend names no provider. The row also names a personal key's owner, so the personal and group budgets the gateway checked before the call are charged by it. A LangWatch API key's call names no key, as before: its managed key refuses a budget of its own (`prisma.gateway-budget.repository.ts`, `assertScopeWithinOrganization`), so its project, team and organisation budgets are the ones the gateway checks, and the row already charges them.
3. **Refused before any model runs.** A key whose blocking budget is spent gets 402 `budget_exceeded` from the gateway's existing precheck, before the door, the payer read or the judge. The precheck reads the key's cached snapshot and the debit lands after the call, so calls made until the debit lands and the snapshot refreshes may overshoot the cap, the same rule as every other provider's calls on that key. A `warn` budget never refuses.
4. **Opt-in per key, off by default.** `VirtualKey.config.langwatchModels` (boolean, default false, in the existing JSON column: no migration). Set by one checkbox on the key's edit drawer, or `config.langwatchModels` on the API. Off, the key is refused exactly as today. On, the key's served list gains the LangWatch models beside its own providers. It is a separate switch, not an entry in `modelsAllowed`, because `modelsAllowed: null` means "every model" and must not silently start spending on LangWatch models for every existing key.
5. **System One and Decisions only.** The gateway admits a virtual key on those two operations by name; `/v1/pii/*` keeps its Strict payer and stays LangWatch API key only, and the list served to a virtual key leaves the PII model out. Chat completions and Responses, when they land, add their operation to that list deliberately.
6. **A project the key reaches carries the call.** The judge's spend and rate share are per project, so the switch acts only while the key has a trace project its scopes reach (the reach check agent targets use). Every key saved today names a trace project, so no save is refused for it; a key whose scopes no longer reach it, or an older key with none, is offered no LangWatch models and is refused as today, with a message naming the fix. The gateway sends the project from the same config snapshot that admitted the key, never the one its sign-in token was made with, so a key moved between projects is never let in for one and charged to the other.
7. **Only where the organisation has LangWatch models.** The `release_langwatch_models_api` release gates a virtual key's call as it gates a LangWatch API key's sign-in: the door refuses System One and Decisions with 400 `model_not_allowed` before the payer or the judge, and the drawer shows no checkbox. A key switched on keeps its setting, and calls again once the release is on. Its model list may still name the LangWatch models meanwhile; the door refusal is what holds (the list is not money).

## Consequences

- A team uses its existing virtual keys for LangWatch models, with a per-key limit; no second kind of key to hand out.
- A virtual key's own rate limit, guardrails, policy rules and allowed-models list do not apply to its LangWatch models calls, as for a LangWatch API key today; the switch is the key's only say, and the organisation's models rate limit still applies. Follow-up.
- Trade-off: the key's cap is checked before the call and charged after it, so calls until the debit lands and the snapshot refreshes can overshoot it (decision 3). A hard per-call hold would need a reservation in the gateway that no other provider has.

## Revisions

- v1, 2026-12-21: draft with both options and the recommendation; decision 1 open for the owner.
- v2, 2026-12-21, captain Sergio: option A accepted, and LangWatch models are one checkbox on the key's edit drawer, off by default (decision 4).
- v3, 2026-12-21: review found the release was asked only of LangWatch API keys; decision 7 gates virtual keys too.
- v4, 2026-12-21: PR review: the row names a personal key's owner; a LangWatch API key's budgets stay as before (decision 2); overshoot bounded by the debit and snapshot lag (decision 3).
- v5, 2026-12-22: issue #10846 closed with no code change: a LangWatch API key's managed key cannot carry a budget, so nothing is checked that is not charged (decision 2, Context).
