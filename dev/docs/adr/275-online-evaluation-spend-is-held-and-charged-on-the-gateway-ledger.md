# ADR-275: Online evaluation spend is held and charged on the gateway's budget ledger

**Date:** 2026-12-23

**Status:** Proposed. Supersedes decisions 1 to 5 of [ADR-241](./241-online-evaluation-daily-cap.md) and decision 5 of [ADR-193](./193-platform-calls-on-stored-credentials-report-usage.md) for online evaluations.

> One line: before a judge call, evaluation asks the gateway module in the same process to **reserve** the call against every budget it falls under, its own daily cap included; the **ledger row the call already writes** is the spend; the reservation counts until that row can be read, so a slow ledger never lets a cap be passed.

## Context

- Judge calls already write one row each to the gateway spend ledger and are debited from project, team and organisation budgets (ADR-193). Nothing asks those budgets before the call, and the rows name neither a key nor the evaluation.
- The daily cap keeps its own spent total in Redis (`EvaluationDailySpendRepository`), seeded from Postgres `Cost` rows. It holds the day's mean cost, zero before the first call, so a burst on a new day passes it.
- Gateway budgets have no fast counter. The Go gateway compares a cached snapshot of the ClickHouse ledger, and ADR-270 records that a hard hold would need a reservation the gateway does not have.
- Evaluation reaches the gateway through a channel binding (`HttpEvaluationChannels.binds`), which adds no peer cycle. It runs in-process, so it needs no gateway service.

## Decision

1. **Reserve, call, settle.** `GatewayApi.reserveSpend` takes the project, the hidden key, the evaluation, the run id, the expected price and the evaluation's daily cap. It resolves the same budgets the debit writer resolves, and grants or refuses all of them together. `settleSpendReservation` replaces the expected price with the real one, or drops it when the call spent nothing. The check reads Redis and, once per refresh, ClickHouse; it calls no other service.
2. **One row charges everything.** The rows ADR-193 and ADR-174 already write gain the hidden key, the evaluation id and the run id. No path gains a second row. A LangWatch model's call keeps its one priced row, billed as today.
3. **The daily cap is a budget bucket.** The debit writer also debits `(ONLINE_EVALUATION, monitor id, DAY)` for a row that names an evaluation, with or without a cap, so a cap set at noon counts the morning. The limit stays `Monitor.dailyCapUsd`; no `GatewayBudget` row mirrors it. The day stays the UTC day. Other budgets keep their own window and time zone.
4. **What holds the reservation.** One Redis store owned by the gateway holds amounts the ledger cannot show yet, never a spent total. A budget's standing is its last ledger reading plus every amount that reading could not have seen: calls in flight, settled calls whose row has not landed, and rows that landed after the reading began. The debit writer marks an amount landed after its insert. A reading is reused for 10 seconds. An amount in flight lapses after 15 minutes; a settled one stays until its row lands or its period ends.
5. **The expected price is an upper estimate.** It is the prompt's own size at the model's rate plus an answer allowance (ADR-243's pricing). An engine with no rate expects its dearest call of the last day; with none, it takes what is left of the evaluation's cap, so its calls run one at a time until a price is known. A run refused only because of amounts in flight waits and is tried again; it is skipped only when it still does not fit after the retry window.
6. **Guardrails are charged, never stopped.** A guardrail reserves nothing and is never refused by a budget, as PII redaction is not (ADR-201 decision 8). Its spend still counts.
7. **The hidden key.** `VirtualKeyPurpose.ONLINE_EVALUATIONS`, one per project, made on the first reservation under a unique external id. Its secret is dropped as it is minted and the gateway refuses to resolve the purpose. It is left out of key lists, key counts and revocation, and is named "Online evaluations" in usage and in the budget target picker. A budget may target it.
8. **What a person sees.** The run is a reported skip with reason `budget_exceeded` (or `daily_cap_reached`) and names the budget and when it resets. The evaluation reads "Stopped by budget until <time>". One fact is recorded per evaluation, budget and period; the budget's own crossing notice is the only message sent. Skips count toward neither the error rate nor billing. Each later trace asks again, so a raised limit or a new period starts it with no job, and the first grant clears the mark.
9. **Failure.** Redis down: the ledger reading alone decides. ClickHouse down: the last reading plus the held amounts decide. Both down: the run goes ahead and is logged.
10. **Rollout.** Behind `release_online_evaluations_editor`, like the cap today. A migration step, once older processes are gone, copies the day's `Cost` rows that carry `daily_cap_day` into the evaluation buckets, keyed by cost id. New runs do not write that field, so nothing is copied twice.

## Rationale / Trade-offs

Routing judges through the HTTP gateway would enforce budgets with no new code, but it adds a hop, needs a gateway service on every install, and has no hold: its check overshoots by whatever is in flight. A `GatewayBudget` row per cap would list caps on the Budgets page, but keeps one number in two tables and adds an enum value the previous release cannot read.

## Consequences

- An organisation, team or project budget that blocks now stops online evaluations too. Until now they were only charged to it.
- A cap can be passed only by the difference between a call's real price and its estimate, times the calls in flight.
- Holds for the Go gateway's own traffic, and a cap day in the project's time zone, are left for later.
- While old and new processes run together, neither sees the other's holds; the migration step corrects the day's total afterwards.
- Removed: `EvaluationDailySpendRepository` (Redis and memory), its Lua scripts, seeding and claims, `EvaluationCostRepository.findMonitorSpend` and `extraInfo.daily_cap_day`. `Cost` rows stay for the costs page.

## References

- Specs: `modules/evaluation/specs/online-evaluation-budgets.feature`, `modules/gateway/specs/gateway-spend-reservation.feature`
- ADR-174, ADR-193, ADR-201, ADR-241, ADR-243, ADR-270
