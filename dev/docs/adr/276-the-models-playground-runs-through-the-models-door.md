# ADR-276: The Models Playground runs through the models door, paid as a model call

**Date:** 2026-12-22

**Status:** Accepted (Feature LW Models plan, 2026-12-22). Amends [ADR-252](./252-prepaid-credits-pay-for-langwatch-models-calls.md) decision 5 (credits pay API calls) to include one in-app caller, the Playground, and narrows the evaluator's ADR-002 money rule (in-app hosted calls are Instant Evals) by that one exception.

> One line: a **Playground run** is one call through the **LangWatch models door** under the **project's managed key** (`lwm_<projectId>`), asked by a member holding **`models:call`**, served only when **`release_langwatch_models_api` and `release_model_credits`** are both on, and **paid like an API call** (credits, then the monthly bill), never the $1 free allowance.

## Context

- The Models area (Overview, Usage, API keys) shows prices and a quickstart but offers no way to try a model without code. The design promises a Playground: pick one of the four models, a mode, paste text, Run, see the answer, latency and exact cost; PII shows its price per character first.
- Every LangWatch models call already goes through one place, `LangwatchModelsDoorService.answer` (`modules/gateway/process/src/services/langwatch-models-door.service.ts:142`): it checks the body, asks who pays (`paymentOf`, lines 290-325), calls the judge or the PII model and answers the exact `cost_usd`.
- A LangWatch API key (`sk-lw-`) calls the door under its project's managed key `lwm_<projectId>` after a `models:call` check (`langwatch-models-door-key.service.ts:56-69`). That key carries no virtual key budget (`spendKeyOf`, `gateway-config-wire.rules.ts:639`).
- With `release_model_credits` off, the door's payer answers `not_released` and the call draws the free allowance as `instant_eval` (ADR-252 decision 8). The Prompt Playground (`/api/playground`) cannot call `langwatch/*` and draws no credits.

## Decision

1. **One route, in the gateway module.** `langwatchModelsPlayground.run`, a tRPC mutation beside `gatewayUsage.langwatchModels` (`gateway-usage.trpc.ts:47`), declared with `.withPermission("models:call")` at the route's project. `models:call` is the permission a member's key needs to run these models and a viewer's never has (`modules/authz/contract/src/roles.ts:103-104`). Rejected: `gatewayUsage:view` (a viewer would spend money); an organisation-wide check (runs land in a project's usage).
2. **Through the door, never beside it.** The service ensures the project's managed key (`ensureForProjectInternal`, the API key path's upsert) and hands the door the same envelope the gateway would sign: `virtual_key_id = lwm_<projectId>`, the organisation, the project and a wire body built from the mode. Body checks, refusals, judge routing, PII pricing and the ledger rows are the door's. Rejected: calling `InstantEvalJudgeApi` and `DataPrivacyApi` directly (a second payer path to keep in step); extending the Prompt Playground (it cannot reach `langwatch/*`).
3. **Paid only, or not at all.** The door is asked in a paid-only mode: a payer answer of `not_released` is refused `models_playground_not_enabled` (403) before any judge call, so a Playground run never draws the free allowance. `release_langwatch_models_api` off is refused the same way. The page reads both flags and shows a not-enabled state instead of Run. Rejected: inheriting the door's `not_released` path (challenge round 1: the run would be paid from the $1 and refuse `budget_exceeded` at zero, no Add credits).
4. **One table of modes.** Instant: Decision. Evals: Judge, Decision. Judge: Judge. PII Redaction 1: PII. Judge becomes a chat call with a fixed verdict schema (`passed`, `score`, `reasoning`), because chat requires a JSON schema (`langwatch-models-completion-wire.rules.ts:92-96`); Decision becomes System One with the member's one yes or no question; PII becomes `pii-redact`.
5. **Refusals keep the door's code.** A refusal is thrown as `LangwatchModelsRunRefusedError` carrying the door's code and status (`credits_required`, `credits_exhausted`, `pii_credits_required`, `pii_price_not_accepted`, `payload_too_large`, `rate_limited`, `hosted_service_unavailable`, `model_call_incomplete`). The page answers the three credit codes with Add credits (Plan & billing, `credits-client.ts:27-34`).
6. **Cloud only.** Self-hosted shows the quickstart line as Usage does (`langwatch-models-usage.screen.tsx:37-58`); the route refuses `models_playground_not_enabled` off Cloud.
7. **The balance is billing's.** The page reads `credits.summary` only with `release_model_credits` on and `organization:view` (`data-privacy-host-mount.tsx:146-160`) and refetches it after a run.
8. **A run answers to the API's budgets and request limit (#11016).** The door has neither check: an API call meets both in the gateway first (`services/aigateway/app/hosted_services.go:49-60`), and a run never passes the gateway. So before the door the service counts the run against the organisation's LangWatch models limit (`LW_GATEWAY_MODELS_ORG_RPM`, default 600, 0 off; a 60 s window per organisation in Redis, shared by the app replicas) and asks the gateway's own `checkBudget` at a projected cost of 0. A spent blocking organisation, team or project budget refuses `budget_exceeded` (402) with the gateway's meta (`budget_id`, `budget_scope`, `budget_window`), so the page names it from the presentation registry; over the limit refuses `rate_limited` (429). The scope filter is `findKeylessBudgetBlocks` in the gateway contract, the rule Instant Evals already used (ADR-193): a per-end-user, person or key budget has nothing to charge here, as the gateway's precheck skips a per-end-user budget with no end user. A check that cannot run does not refuse, as the gateway's precheck (`refuseOverBudget`). A counter that cannot answer does not refuse either: Redis down must not stop every run, and the payer still meters each one. Both checks get 2 s, the deadline the config spend read already uses (`settleBefore`): a store that hangs rather than fails (the shared Redis connection retries without limit) lets the run go ahead instead of stalling it. Trade-off: the app's window and the gateway's per-replica bucket count separately, so an organisation can send up to the limit through each; and the app's window is shared by every app replica where the gateway counts per replica, so the same value is stricter for runs. Both stay a safety limit, not a quota. Rejected: routing runs through the gateway's public door (needs the managed key's secret, which is never stored in the clear); a second budget rule in the service.

## Constants

| name                                 | value                                                        | purpose                                         |
| ------------------------------------ | ------------------------------------------------------------ | ----------------------------------------------- |
| `PLAYGROUND_MAX_TEXT_CHARACTERS`     | 8,000 (`PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS`)           | one limit for every mode, the PII model's batch |
| `PLAYGROUND_MAX_QUESTION_CHARACTERS` | 1,000                                                        | a Decision question                             |
| `PLAYGROUND_MAX_CRITERIA_CHARACTERS` | 2,000                                                        | a Judge's what to check                         |
| Judge verdict schema                 | `{ passed: boolean, score: number 0..1, reasoning: string }` | the Judge mode's answer                         |
| refusal code                         | `models_playground_not_enabled` (403)                        | a flag off, or off Cloud                        |

The limits are for cost and size safety: a member pastes into a box, and a run spends money. The
text limit is copied from the PII model's batch (`PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS`, which the
API's PII door already refuses above with 413), so one paste fits one call in every mode. The question
and criteria limits have no precedent in the repo; they are chosen to hold a sentence or a short rubric
and keep the judge prompt small. The page never cuts input: it counts the text and refuses to run over a
limit, and the route's input schema refuses the same limits when the page is bypassed.

## Invariants

| invariant                                  | how                                                                                                                                                                                                            |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A run is charged once, by the door         | one door call per run, fresh request key (door `getRequestKey`); unit test counts door calls                                                                                                                   |
| A run never draws the free allowance       | paid-only mode refuses `not_released`; a PII run passes `paidOnly` to data-privacy, which skips the free list and always asks billing who pays; unit tests for both                                            |
| The shown cost is the drawn cost           | the result's `costUsd` is the door's `usage.cost_usd`; prove: balance drops by exactly that                                                                                                                    |
| A viewer never spends                      | `.withPermission("models:call")`; integration test                                                                                                                                                             |
| A run runs only with someone to pay for it | with no eligible payer (credits, or the monthly bill) the door refuses `credits_*` or `pii_credits_required` before the model runs (ADR-252 decision 3); zero credits alone is not that case, see Consequences |
| Only who may spend runs                    | `.spends()` on the route refuses an unconfirmed or held account (ADR-220, ADR-223); declaration test                                                                                                           |
| A run's text stays out of the audit trail  | `text`, `question` and `criteria` are redacted for `langwatchModelsPlayground.run`; audit unit test                                                                                                            |

## Assumptions

| assumption                          | breaks if false                                                                                                                              |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| The door stays the only charge path | a run could be charged outside the credits rules                                                                                             |
| `lwm_<projectId>` stays budget-free | a key budget would cap Playground runs silently                                                                                              |
| Members press Run at human speed    | no per-member rate limit: a script on the route spends credits as fast as the API would, up to the organisation's request limit (decision 8) |

## Gates

| path                  | reversible? | blast radius | gate                                                                                           |
| --------------------- | ----------- | ------------ | ---------------------------------------------------------------------------------------------- |
| run route and service | yes (flags) | large: money | unit and integration tests above; proof on paymentsim that the balance drops by the shown cost |
| the screen            | yes         | small        | component tests per state; before and after screenshots                                        |
| new app code          | yes         | small        | presentation and remediation entries, lint                                                     |

## Rejected alternatives

- A free Playground allowance: new pricing the owner ruled out.
- Paying from the $1 in-app allowance: the owner ruled a run is a model call (ledger default).
- A browser call to the public gateway with a model key: needs a key the member may not have, and shows it in the page.

## Consequences

- Positive: one charge path; Playground runs show in Usage under the project, like API key calls, once #10925 lands (Models Usage does not count credit-paid calls before it).
- Negative: no rate limit beyond the payer's own and the organisation's LangWatch models limit (decision 8); the 60 s paying cache admits runs for a minute after the balance reaches zero (ADR-252 decision 7, LangWatch absorbs it).
- Neutral: Add credits returns to Plan & billing, not the Playground; a `models` return value is a billing contract change.

## Open questions

- A trace id as input (ledger R2, after this lands). Owner: Models lane.
- Add credits returning to the Playground. Owner: billing.

## Revisions

- v1, 2026-12-22: forks decided by precedent (paths above); challenge round 1 (two refuters, other-vendor judge, FAIL on the `release_model_credits` off case) added decision 3, the balance gate in decision 7 and the not-enabled refusal. Captain: the Feature LW Models plan's ledger defaults; the precedents cited per decision.
- v2, 2026-12-22: renumbered from 272 (another ADR took it). Review of #10929: The gate "nothing runs at zero" becomes the payer rule (a run needs an eligible payer; the 60 s paying cache still admits a run just after zero). PII runs pass `paidOnly` through to data-privacy, the run route `.spends()`, and a run's text is redacted from the audit trail.
- v3, 2026-12-23: renumbered to 275 (273 and 274 went to other ADRs). Review of #10929: the input limits are named with their reason above, shown with a counter and never cut silently.
- v4, 2026-12-23: renumbered to 276 (275 went to #10935).
- v5, 2026-12-23: decision 8 (#11016). The managed key has no budget of its own, but the project, team and organisation budgets and the LangWatch models request limit bind a run as they bind an API call; found by the post-deploy check of #10929.
