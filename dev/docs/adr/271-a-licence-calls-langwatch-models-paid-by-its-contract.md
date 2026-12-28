# ADR-271: A licence calls LangWatch models on Cloud, paid by its contract

**Date:** 2026-12-22

**Status:** Accepted (Feature LW Models plan, 2026-12-22). Extends [ADR-156](./156-connected-self-hosted.md) (hosted services metered against the licence) to LangWatch's own models, and [ADR-252](./252-prepaid-credits-pay-for-langwatch-models-calls.md) decision 2 (the `licence` payer) to calls that reach Cloud with a licence.

> One line: a **licence entitled to `managed_models`** may call **Instant, Evals and Judge** on LangWatch Cloud; the call is **paid by the licence's contract** (its prepaid commit, then overage when the contract allows it), recorded as **hosted Instant Evals spend** (`instant_eval`), never the $1 free allowance, and stopped at the **contract budget**; card credits for a licence organisation come later.

## Context

- A self-hosted install reaches Cloud with its licence: `Bearer lwl_<sha256>` plus `X-LangWatch-Instance`, resolved to the licence's managed key (`purpose: CONNECT`, scoped to the licence organisation, trace project = its hidden governance project; ADR-156 decisions 3 and 4, `connect-managed-key.service.ts`).
- Today that key reaches none of LangWatch's own models. System One and Decisions refuse with `model_not_allowed` because its config lists no hosted models (`services/aigateway/app/langwatch_models.go`, `refuseHostedModelsCall`; `gateway-config-wire.rules.ts`, `servedLangwatchModels`); chat and Responses never reach the hosted lane for a key that is not a LangWatch key (`adapters/httpapi/router.go`, `chatHandler`).
- The licence already has a contract: an organisation budget `externalId = connect-contract`, `MANUAL`, `BLOCK`, cap = commit, checked before every hosted call (ADR-156 section 5; `hosted_services.go`, `refuseOverBudget`) and billed through the connected usage subscription with a Stripe credit grant (ADR-156 section 7).
- Only Instant Evals reach Cloud through the licence today (`/v1/instant-evals/classify`), paid by that contract and never by the free allowance (ADR-156 section 5).
- ADR-252 left open "self-hosted model calls through Connect, paid by the licence organisation's Cloud credits" (ADR-250 phase 5).

## Decision

1. **The entitlement is `managed_models`.** A licence whose registry row names `managed_models` may call LangWatch models; one without it is refused `connect_service_not_entitled` (403), as dispatch already refuses it (`dispatch.go`, `refuseUnentitledManagedModels`). No new service: the install's Connect page already promises `langwatch/<model>` under that service (`enterprise/modules/licensing/browser/src/model/hosted-services.ts`).
2. **What a licence serves.** Instant and Evals on System One, Decisions, chat and Responses; Judge on chat and Responses (it answers no questions, `langwatch-models-systemone-wire.rules.ts`). PII Redaction 1 is not served through the licence: self-hosted PII runs in the customer's cluster and the licence decides, never priced (ADR-213, ADR-201).
3. **The entitlement is the release.** A licence call does not read `release_langwatch_models_api`: a hosted service the licence names is on (ADR-156 founder decision 5). The gateway reads no per-model release flag for any caller, and none is added here.
4. **The contract pays.** The models door answers a licence key's call as paid without reading credits or `release_model_credits`, and passes it to the judge as a model call, so the $1 Instant Evals allowance is neither checked nor counted (ADR-252 decision 5). The connect-contract budget is the stop: checked before the call (402 `budget_exceeded`) and charged by the spend row, which names the managed key (ADR-270 decision 2).
5. **A licence call is recorded as `instant_eval`, like hosted classify.** The ledger row of a judge call made with a `CONNECT` key has request type `instant_eval`, never `langwatch_models`, whichever way it was billed. Card credits pay only `pii_redaction` and `langwatch_models` rows (ADR-252 decision 1), so no licence call can draw them, and the connected meter, term ceiling and statement already count `instant_eval` for a connected contract (ADR-156 sections 5 and 7). Rejected: recording `langwatch_models` and teaching connected billing to count it, because credit allocation reads every `langwatch_models` row of the organisation, the hidden project's included, so a licence organisation that also holds card credits would pay twice (red-team, v2).
6. **Card credits for a licence organisation come later.** A licence call never draws card credits. Trade-off: a licence organisation cannot buy LangWatch models usage by card yet; it tops up through its contract (sales raises the commit mid-term, ADR-156 section 7). Drawing card credits as well would need the contract budget to skip credit-paid spend, or the customer pays twice: a 300 USD credit-paid call would also use 300 USD of a 1,000 USD prepaid commit, which then expires with the term. The statement shows licence model calls on its Instant Evals line until then.
7. **The install keeps the model name** (built in the follow-up PR). The install's `langwatch` provider strips `langwatch/` today (`adapters/providers/langwatch.go`), so Cloud reads `instant-preview` as a vendor model. For LangWatch's own models it forwards the name as is; older installs keep failing until they upgrade.
8. **`release_model_credits` is unchanged.** It still turns on at launch (ADR-252 decision 8); this path is correct with it on or off.

## Constants

| Name                    | Value                              | Purpose                                                |
| ----------------------- | ---------------------------------- | ------------------------------------------------------ |
| Entitlement             | `managed_models`                   | Licence service that admits LangWatch models           |
| Request type            | `instant_eval`                     | Spend row of a licence call, as hosted classify writes |
| Contract budget         | `externalId = connect-contract`    | The cap, organisation scope                            |
| Refusal, no entitlement | 403 `connect_service_not_entitled` | Existing code                                          |
| Refusal, contract spent | 402 `budget_exceeded`              | Existing code                                          |

## Invariants

| Invariant                                        | How                                                                                                                                  |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| A licence call never draws the free allowance    | Door bills it as a model call; test in the door's unit tests                                                                         |
| A licence call never reads or draws card credits | Door skips the payer for a licence key, and its row is `instant_eval`, which credits never pay; tests on the door and the spend rule |
| An unentitled licence reaches no LangWatch model | Config serves none, Go and door refuse; tests on both sides                                                                          |
| A spent contract stops the call before the judge | Existing hosted-lane precheck; integration test                                                                                      |
| An ordinary virtual key is unchanged             | Existing ADR-270 tests stay green                                                                                                    |

## Assumptions

| Assumption                                                                             | What breaks if false                                                                                                |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| The managed key's stored services follow the registry (ADR-156 sync)                   | A revoked entitlement keeps serving until the next sync                                                             |
| Card credits pay only `pii_redaction` and `langwatch_models` rows (ADR-252 decision 1) | A licence call would draw card credits an organisation holds                                                        |
| The contract budget is synced from the licence terms                                   | A licence with no commit has no stop beyond the hosted lane's limits, as hosted Instant Evals today (open question) |

## Gates

| Path                                                   | Reversible? | Blast radius           | Gate                                                                     |
| ------------------------------------------------------ | ----------- | ---------------------- | ------------------------------------------------------------------------ |
| Door pays a licence call by contract                   | Yes (code)  | Large: money           | Unit tests per invariant; review; proof on a Cloud stack with paymentsim |
| Go hosted lane admits a licence key                    | Yes         | Large: public contract | Go tests; spec scenarios bound                                           |
| Spend row of a `CONNECT` key is `instant_eval`         | Yes         | Large: money           | Unit test on the spend rule, licence key and ordinary key                |
| Config serves hosted models to an entitled managed key | Yes         | Medium                 | Unit tests, entitled and not                                             |

## Rejected alternatives

- Card credits first, then the contract: double charge against the prepaid commit (decision 6); a licence organisation has no member to buy by card.
- A new `langwatch_models` licence service: a second switch for what the Connect page already promises under `managed_models`.
- A Connect operation per model, like classify: a second path to the same judge, charged by different code (ADR-156 section 5).
- Routing PII through the licence: self-hosted PII already runs in the cluster under the licence.

## Consequences

- Positive: a licensed install can use Instant, Evals and Judge with no model of its own, billed on the contract it already has.
- Negative: no card purchase for licence organisations yet; older installs need the follow-up release to send the model name.
- Neutral: Cloud customers and ordinary virtual keys see no change.

## Open questions

- Card credits for a licence organisation, with the contract budget skipping credit-paid spend (Feature LW Models plan, later).
- The install's evaluator judge through the licence (#10861).
- A licence with no contract terms has no hard stop, for hosted Instant Evals and these calls alike (follow-up).

## Revisions

- v1, 2026-12-22: forks D1 to D6 decided by the Feature LW Models plan from repo precedent (ADR-156, ADR-252, ADR-270, ADR-213); D1 contract first chosen over card credits after a challenger showed the double charge.
- v2, 2026-12-22: red-team (other vendor) showed that a `langwatch_models` row from a licence key is drawn by the organisation's card credits, since credit allocation reads every project of the organisation. Decision 5 changed from "connected billing counts `langwatch_models`" to "a licence call is recorded as `instant_eval`", the request type hosted classify already writes (captain: ADR-156 section 5 precedent). The no-commit case is an open question shared with hosted Instant Evals.
- v3, 2026-12-22: review: the door refuses a licence without the entitlement with `connect_service_not_entitled` even when a gateway still serves its old config; decision 3 no longer claims a per-model release flag the gateway does not read. A key gone before its spend row is written falls back to `langwatch_models`; keys are removed only with their organisation, so this is accepted (captain: reviewer, other vendor).
- v4, 2026-12-22: install side built (decision 7). The install forwards Instant, Evals and Judge by their full name through the langwatch provider slot, on System One and Decisions as well as chat and responses, instead of asking its own models door, which has no judge off Cloud (captain: map part P4, approved by the Feature LW Models plan). The install knows the names from a list pinned to the catalogue by a test.
