# ADR-275: Online evaluation spend is checked and charged on the gateway's budget ledger

**Date:** 2026-12-23

**Status:** Proposed. Supersedes [ADR-241](./241-online-evaluation-daily-cap.md), except its `Monitor.dailyCapUsd`, capped fact and `cappedUntil`, and decision 5 of [ADR-193](./193-platform-calls-on-stored-credentials-report-usage.md) for online evaluations.

> One line: before a judge call, evaluation asks the gateway module, in the same process, whether the evaluation's daily cap and every blocking project, team and organisation budget have room; the **ledger row the call already writes** charges all of them, and **nothing is reserved**, so calls already running when a limit is reached can pass it.

## Context

- Judge calls already write one row each to the gateway spend ledger and are debited from project, team and organisation budgets (ADR-193). Nothing asked those budgets before the call, and the rows did not name the evaluation.
- The daily cap kept its own spent total in Redis, with holds, claims and a seed from Postgres `Cost` rows. Two totals for one spend could disagree.
- A virtual key's request is checked against a cached reading of the ClickHouse ledger, with no hold. ADR-270 records the same limit there.
- Evaluation reaches the gateway through a channel binding (`HttpEvaluationChannels.binds`), in process, so it needs no gateway service and adds no peer cycle.

## Decision

1. **Ask before the call.** `GatewayApi.checkOnlineEvaluationBudget` takes the project, the evaluation, its daily cap and the judge's model. It reads the evaluation's UTC-day bucket and every blocking project, team and organisation budget that covers the project, and answers go ahead or the budget that stops the evaluation longest. A topic clustering window is one unit: it is asked for before its first embedding call, for the project's embeddings model and its naming model, and its later calls finish and are charged, because half a window has no topics to report. A built-in check that follows fixed rules or detects a language calls no model, so nothing is asked for it.
2. **How old a reading may be.** One second once a bucket has spent half its limit, ten seconds below that and once the limit is spent. Each process keeps its own readings. A project's budgets are read once for all its evaluations, not once per evaluation.
3. **A cap can be passed.** Nothing is reserved. Calls already running when the limit is reached finish and are charged, and so are calls that start before the ledger shows the last ones. The feature file, the customer docs and the help beside the cap field say so.
4. **One row charges everything.** The row a judge call already writes gains the evaluation's id and name in its metadata and the label `online_evaluation`. No path writes a second row. Usage filters on the label.
5. **The daily cap is a ledger bucket.** The debit writer also debits `(ONLINE_EVALUATION, evaluation id, DAY)` for a row that names an evaluation, whether or not it has a cap, so a cap set at noon counts the morning. The limit stays `Monitor.dailyCapUsd`; no `GatewayBudget` row mirrors it and it is not on the Budgets page. The scope is a string in ClickHouse and not a Postgres enum value, which the previous release could not read.
6. **Who may name an evaluation.** Only a row without a virtual key charges an evaluation's day, so a caller's own request metadata cannot. A backfill's rows also carry a backfill id: they charge the budgets and not the evaluation's day. A PII model call is charged when an online evaluation made it; redacting a stored trace still charges no budget (ADR-201).
7. **Guardrails are charged, never stopped.**
8. **What a person sees.** A stopped run is a reported skip with one reason, `daily_cap_reached` or `budget_exceeded`, that says which limit and when it resets. The evaluation reads "Stopped until" that time, whichever day it falls on. A budget that never resets by itself marks it to the end of the UTC day, again each day, and it reads "Stopped until the budget is raised". One `online_evaluation_capped` fact is recorded per evaluation, day, limit, revision and minute, and none while the evaluation reads as stopped, so an hourly budget spent twice in a day is marked twice, and a mark cleared by a late resume comes back with the next stopped trace. Saving another cap, another evaluator or another evaluator label clears the mark. A daily cap is announced by nurturing as before; a budget is announced only by its own crossing notice. Each later trace asks again, so a raised limit or a new period starts the evaluation with no job. Raising a budget changes no evaluation, so the "Stopped until" mark is ended by an `online_evaluation_resumed` fact, recorded by the first run let through, in any process, once a ledger reading taken at that moment also has room: the reading it was let through on may be older than the stop. The check before a batch page names no model, so it never ends a mark. A reading that names a spent limit with an earlier reset records one `online_evaluation_capped` fact that names the later end it takes over, so the mark moves in one step, unless another limit could not be read. A run of an earlier evaluator version can be stopped but changes no mark. An evaluation that no limit can stop, because it calls no model, is a guardrail or its project has the editor off, ends the mark on its next run without asking. Skips count toward neither the error rate nor billing.
9. **Failure.** When the ledger cannot be read, the last reading decides. When there is none, the run goes ahead and the failure is logged.
10. **Behind the editor flag.** `release_online_evaluations_editor` gates the check, for caps and budgets alike. Spend is charged with the flag on or off. Staff can list the organisations already over a blocking budget with the ops function `orgs.over_blocking_budget`, which answers ids and a count.

## How far past a cap a day can end

Measured on native services with one worker process debiting and 3 simulated pods checking, each with its own readings. Every cell is three runs. The figure is how far past the cap the day ended.

| Judge call                | Traces per second | Cap   | Past the cap       |
| ------------------------- | ----------------- | ----- | ------------------ |
| Cheap: 0.00135 USD, 1.5 s | 1.5               | 1 USD | 0.003 to 0.004 USD |
| Cheap                     | 10                | 1 USD | 0.034 to 0.041 USD |
| Cheap                     | 10                | 5 USD | 0.030 to 0.037 USD |
| Expensive: 0.05 USD, 4 s  | 1.5               | 1 USD | 0.34 to 0.35 USD   |
| Expensive                 | 10                | 1 USD | 3.50 to 3.95 USD   |
| Expensive                 | 10                | 5 USD | 2.30 to 2.52 USD   |

The overshoot is an amount in USD, not a share of the cap: a larger cap is passed by about the same. Rate times call duration times price explains most of it, since those calls were running when the cap was reached. The rest is the time until the ledger shows a finished call, usually 0.3 to 1.6 seconds, and the age of the reading.

The dearest row is the exception. Ten expensive calls a second spend 0.50 USD a second, so a 1 USD cap goes from nothing to spent inside one ten-second reading, and the one-second readings never start. With a 5 USD cap they do. In an earlier run, reading every second from the start left that row 2.20 to 2.75 USD past the cap, and reading before every call 2.10 to 2.45 USD, so a shorter age helps only this case and adds load on ClickHouse for every evaluation.

**This is looser than ADR-241's hold for expensive judges.** That hold kept the day's mean cost aside for each running call, so an expensive judge at a high rate stayed near its cap once a mean was known. We took the looser check because most judges cost near the cheap case, where the difference is cents; because it is the check virtual keys already get, on the same total; and because a tighter one needs a reservation store shared by every process. Counting running calls inside one process would not do: production runs ten or more worker processes, and each would see a tenth of them.

## Rolling out and back

- **The day starts at zero once.** On the day of the upgrade the ledger holds no spend that names an evaluation, so each daily cap starts again from zero. Nothing is copied. Project, team and organisation budgets keep what they already counted.
- **Old and new processes together.** During one rolling deploy the old processes count a cap in Redis and the new ones in the ledger. Each enforces the cap on its own spend, so that day can reach about two caps. Neither fails on the other's rows or facts: the new row's extra fields are dropped by the old schemas, and the old monitor module ignores a budget's stop unless its limit equals the monitor's cap.
- **What an old worker gets wrong during that deploy.** It debits a new spend row to the budgets and drops the evaluation's id, so that call is missing from the evaluation's day and the cap is reached later. It reads a budget's stop as a daily cap in nurturing, so members can get the "reached its daily cap" notice for a budget. It counts a `budget_exceeded` skip as a billable event. The last two need the editor flag on, a blocking budget spent and an old worker still running. No new ones happen once the last old worker stops, and we accept them for the minutes a deploy takes. What was already written stays: the missing calls are not added to that UTC day, which ends at midnight, and a skip already counted stays in the billing meter. Nothing reconciles them.
- **Rolling back keeps caps working.** The previous release seeds a missing Redis counter from the day's `Cost` rows that carry `extraInfo.daily_cap_day`. This release goes on writing that field for one more release, so a rolled-back process starts from what this one spent. If its counter for the day already existed, that day can again reach about two caps.
- A run that was judged and paid, but whose report was lost, and that is retried after the cap is reached is recorded as skipped. ADR-241's claim let it through. This is rare.

## Consequences

- When the evaluator is a workflow, the calls of its LLM nodes name the evaluation. An evaluator node or a nested workflow calls back the public API with the project's key, where a caller cannot be trusted to name an evaluation, so those calls are charged to the budgets and not to the evaluation's day. The previous release did not count them toward the cap either.

- A blocking project, team or organisation budget now stops online evaluations. Until now they were only charged to it.
- A budget limited to one model provider is asked for the model the judge runs on: the one its settings name, or for an LLM judge that names none, the project's default model. A check the upgrade moved to such a judge asks a model of the project's own provider where the default cannot be called, and is asked for that one. Workflows and code evaluators, which may call several models, and the check before a batch page are charged to such a budget and not stopped by it. Topic clustering is asked for with both models it calls, so a window with no new topic to name still stops when the naming model's provider budget is spent.
- ClickHouse serves one small read per evaluation, and one per project and model, every one to ten seconds in each process that judges traces.
- Removed: `EvaluationDailySpendRepository` (Redis and memory), its Lua scripts, holds, seed and claims, and `EvaluationCostRepository.findMonitorSpend`. `Cost` rows stay for the costs page. `extraInfo.daily_cap_day` goes one release later.

## Alternatives

- **Reserve each call's expected price.** Holds a cap tightly, and needs a new shared store, a price known before the call, and a rule for calls that never settle.
- **Send judges through the HTTP gateway.** Enforces budgets with no new code, adds a hop and a service every install must run, and overshoots by the same running calls.
- **A `GatewayBudget` row per cap.** Lists caps on the Budgets page, and keeps one number in two tables.

## References

- Specs: `modules/evaluation/specs/online-evaluation-budgets.feature`, `modules/gateway/specs/online-evaluation-budget-check.feature`, `modules/monitor/specs/monitor-daily-cap.feature`
- ADR-174, ADR-193, ADR-201, ADR-241, ADR-261, ADR-270
