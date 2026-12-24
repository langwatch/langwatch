# ADR-241: An online evaluation holds part of its daily cap before each judge call

**Date:** 2026-12-13

**Status:** Superseded by [ADR-275](./275-online-evaluation-spend-is-checked-and-charged-on-the-gateway-ledger.md). `Monitor.dailyCapUsd`, the `online_evaluation_capped` fact and `cappedUntil` stay, and the Redis counter and its holds are gone. Three points below changed with it: a run skipped as `budget_exceeded` counts as capped too, a stop can be recorded again while the evaluation is not marked, and an `online_evaluation_resumed` fact clears the mark before its time.

> One line: behind `release_online_evaluations_editor`, a monitor with `dailyCapUsd` holds the
> mean cost of the day's calls in a Redis counter per monitor and UTC day before each judge call,
> skips the run as `daily_cap_reached` when the hold would pass the cap, counts a settled cost
> once by its cost id, and records one `online_evaluation_capped` fact per day and cap, which
> monitor turns into `cappedUntil` on the monitor row.

## Context

ADR-235 stores `dailyCapUsd` on a monitor, but nothing enforces it. Each run already writes a
`Cost` row, and summing those rows on every run does not scale. Instant Evals holds budget in
Redis (`RedisInstantEvalBudgetReservationsRepository`), and the error-rate count
(`RedisMonitorErrorRateRepository`) shows how evaluation keeps a per-monitor counter and tells
monitor through a lifecycle fact. Auto-pause is the wrong tool: a cap is a stop until the next
day, not a switch someone has to turn back on.

## Decision

1. **Counter.** Keys `evaluation:daily_spend:{<projectId>:<monitorId>:<UTC day>}:*`, one hash
   slot per monitor and day, 48 hour lifetime: `totals` (`spent` in nano-USD and `calls` that
   spent), `holds` (one field per run: amount and when it lapses), `counted` (settled cost ids)
   and `capped:<cap in nano-USD>:<monitor revision>` (the fact's claim).
2. **Hold before the call.** In the execution outcome, before the receipt runs the evaluator, one
   Lua script drops lapsed holds and grants a hold of the mean cost of the day's calls (zero before
   the first) unless spent plus held reaches the cap or spent plus held plus the hold passes it.
   A refusal ends the run as a reported skip with reason `daily_cap_reached`, so the trace shows
   why. Two workers holding at once are serialised by Redis. A hold whose cost id is already
   counted is granted with nothing held: a retry of a run whose judge call settled (its result
   failed to store) is not turned into a cap skip.
3. **Settle and release.** A settled call drops its hold and adds its cost once, keyed by its cost
   id (the receipt's, or the id the receipt would have written), so a retry or a redelivery is not
   counted twice. A call that throws drops its hold and adds nothing. A hold lapses after 15
   minutes, so a worker that died mid-call blocks the budget for at most that long.
4. **Source of truth.** The `Cost` rows. When `totals` is missing (lost or never written today),
   the hold reads from Postgres the monitor's `TRACE_CHECK` cost rows with a positive amount (as a
   settle counts calls) whose `extraInfo.daily_cap_day` names that day, written from the day's
   start to one hour past its end, and seeds the counter in one script that writes only when no counter exists, so two seeders cannot both
   write; then it holds. The total and the ids come from one read of the rows, and the seed marks
   those ids counted, so a retry of a run it read is granted holding nothing. The ids are staged in
   batches that each set their own expiry; a seed whose staged ids lapsed writes nothing and the
   run goes ahead uncounted, so the next hold seeds again. A settle against a missing counter
   keeps its id and cost aside, and the seed adds it unless it read that row. A counter that cannot be reached lets the run through,
   logged; the cap is a spend guard, not a billing ledger.
5. **Fact.** The first refusal of a day by spend alone (not by holds of calls in flight, which may
   still fail and free the budget) claims `capped:<cap>:<monitor revision>` with `SET NX` for 5
   minutes and records `lw.evaluation.online_evaluation_capped` on the evaluation lifecycle
   pipeline: project, monitor, day, cap, monitor revision, spent and `resumesAt` (the next 00:00
   UTC). A recorded fact keeps its claim for the day; one that could not be recorded gives it
   back, and one whose worker died lapses after the 5 minutes, so a later refusal records it (the
   event's idempotency key keeps a repeat to one fact). Any edit of the monitor, a cap change
   included, makes a new revision and so a new claim. Nurturing and notification may subscribe
   later; this ADR does not send anything.
6. **Monitor's side.** Monitor peer-subscribes to the fact and writes `cappedUntil = resumesAt`
   on the monitor row with a conditional update that keeps `updatedAt`, so marking is not an edit
   and the error-rate revision is untouched. A fact about another revision is ignored, and a mark
   never moves `cappedUntil` back. Every monitor read returns `cappedUntil`; a monitor reads as
   capped while it is in the future. A write that changes `dailyCapUsd` clears it, and a copy of
   the monitor starts without it.
7. **What counts.** Every run of the `executeEvaluation` command whose monitor has a cap and is
   not a guardrail. Runs by hand (`runEvaluator`, re-score, Test it) do not take this path. A
   backfill (plan 7.2) will carry its own confirmed amount and not count here. The UTC day is the
   day the hold was taken: a call that crosses midnight counts toward the day it started. Every
   online run writes that day into its cost row as `extraInfo.daily_cap_day` (no new column), so
   a seed counts each call toward the same day its settle did. A run with no cap carries the day
   it started, so a cap set at noon seeds from the morning's runs. Cost rows written before this
   release carry no day and are not seeded.
8. **Flag.** Only with `release_online_evaluations_editor` on, read once per capped run through
   the same reader the trace matching uses. Off or unreadable, a cap is not enforced.

## Rationale / Trade-offs

A per-call hold keeps overspend bounded by the calls in flight times their cost, which is cents,
without a lock. The day's mean is the best per-call price the runtime has until the live estimate
(plan 2.5) exists; it under-holds the first call of a day, which is fine because spent alone still
stops the next. Writing the state on the monitor row costs one column and one write per monitor
and day, and lets the list read it with the monitor instead of reaching into evaluation's Redis.

## Consequences

- A capped monitor writes one skipped run per matched trace until midnight, like other reported
  skips, so the trace says why it was not judged.
- A call that settles more than an hour after its
  day ended is left out of that day's seed.
- `Monitor.cappedUntil` is a new nullable column; the previous release ignores it.

## References

- Specs: `modules/evaluation/specs/online-evaluation-budgets.feature`,
  `modules/monitor/specs/monitor-daily-cap.feature`
- ADR-235 (the query and `dailyCapUsd`), ADR-238 (cost priced at the call), ADR-239
