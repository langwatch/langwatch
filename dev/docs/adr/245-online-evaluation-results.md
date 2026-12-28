# ADR-245: The online evaluations list and Results tab read evaluation_runs by when each run was scheduled

**Date:** 2026-12-13

**Status:** Accepted

> One line: `evaluations.listOnlineEvaluationSummaries` reads every online evaluation's last seven
> days (runs, result, cost per day) in one ClickHouse statement over `evaluation_runs`, and
> `evaluations.getOnlineEvaluationResults` reads one evaluation over any window up to 400 days,
> split by evaluator version. Both count online and backfill runs at their latest revision, bucket
> a run by its `ScheduledAt` in the reader's time zone, and answer only while
> `release_online_evaluations_editor` is on.

## Context

- The new online evaluations list (S1) shows, per evaluation, the last 7 days' result (pass rate,
  mean score or label share), the runs and the cost per day, and whether its daily cap stopped it
  ("Capped until tomorrow", ADR-241). The Results tab (S4) charts one evaluation over a chosen
  window, shows the label share and the score spread, and splits the chart by evaluator version
  so a new version's effect is visible.
- Since plan row 1.1, each run in `evaluation_runs` records `Origin` (online or backfill),
  `EvaluatorVersion` and `CostUsd`, but only on runs of the online runtime and only while
  `release_online_evaluations_editor` is on.
- Nothing reacts to a `backfill` or `audit` result (`modules/evaluation/specs/audit-results.feature`).
  An `audit` result is also never stored where results are read: it writes no row in
  `evaluation_runs`, `evaluation_analytics` or its rollup, and no outcome on the trace. More than
  thirty reads take results from `evaluation_runs`, so the rule is on the write, not on each read.
- Whoever writes `audit` results first has to keep five rules:
  - It ships one release after these guards, because an older worker stores, bills and alerts on
    an audit.
  - An audit gets an evaluation id of its own, never the id of the result it judges again: the id is
    the event's aggregate, and everything about one evaluation is found and erased by it. Its report
    also has an idempotency key of its own, so an audit that breaks this rule replaces no event.
  - An audit is sent as one `reported` event, with no scheduled, started or attempt-failed event.
    Those carry no origin, so each of them would store a run, and the stuck-run sweep would end it
    as an ordinary error.
  - The results get a store of their own, beside the check that asked for them.
  - Deleting a trace forever finds its evaluations through `evaluation_runs`. The store of the
    audits has to take part in that erasure, or an audit's event outlives its trace.
- The online runtime files every run under the monitor's id: the trace trigger sends
  `executeEvaluation` with `evaluatorId: monitor.id` for trace-level and thread-level monitors
  alike, and the runtime loads the monitor by that id (a run under any other id finds no
  monitor and never runs). The trace-level match plan (ADR-239) is decided inside that run.
- The legacy evaluate route (`/api/evaluations/{slug}/evaluate`) files a guardrail call on a
  monitor's slug under the monitor's id, with no `Origin`. An evaluate call (no `as_guardrail`)
  is filed under the caller's `evaluator_id` or an id derived from the name, never the monitor's:
  it is the caller's run, not the online evaluation's. A caller can still name another
  monitor's id as `evaluator_id`, so the id alone does not keep an evaluate call out of that
  monitor's results.
- The existing seven-day trend (`getMonitorPerformanceForProject`) joins `trace_summaries` to
  bucket each run by its trace's time. That join reads every trace of the project in the window.
- Before `CostUsd`, a monitor's spend lived in Postgres `Cost` rows indexed without time, so a
  week of a busy monitor scanned millions of rows.

## Decision

1. **The evaluation module answers both.** Two tRPC queries on `evaluations`, both behind
   `evaluations:view`: they return counts, rates and cost, never a trace's content. The same two
   operations are on `EvaluationApi` for the transport. Off the editor flag, both refuse with
   `online_evaluations_editor_not_enabled` (403) before any read. A flag lookup that fails
   fails the read with its own error: the state is unknown, so it is not reported as off.
   Cost is spend, so it follows `cost:view` as on a trace: the service asks the trace module's
   viewer protections for the caller, and a caller without `cost:view` (a viewer, a lite member)
   reads every cost field, per day and per version, as null. Runs and results are unchanged.
   A third query, `listOnlineEvaluationLatestResults`, lists an evaluation's newest results with
   each one's trace name, duration and details. Details and error text quote captured content or
   tool calls, so a caller who may not read captured content or tool calls gets them as null, by
   the same viewer protections.
   For everyone else they are redacted for keys and cut at 200 characters. The trace's name stays,
   as the trace list shows it to every viewer. The Results tab's failure reasons and the list's
   skip reason are left out for a caller who may not read captured content or tool calls, for the
   same reason.
2. **One statement for the whole list.** The list asks `MonitorApi.list` for the project's
   monitors and runs one statement over `evaluation_runs` for all of them, grouped by monitor and
   day. A project without monitors runs none. `cappedUntil` comes from the monitor row and is
   shown only while it is in the future.
3. **Which runs count.** Each run at its latest revision (`argMax` by `UpdatedAt` per
   `EvaluationId`), `Origin` online or backfill. A run with no `Origin` predates the column (or
   the editor flag) and reads as online unless it is a guardrail, which the legacy evaluate
   route filed. Audit runs never count, and neither do `evaluate` runs: a plain call to the
   evaluate route, guardrail or not, under whatever evaluator id the caller named. Runs of removed traces are left out. The statement is bound by
   `TenantId = {tenantId:String}`.
4. **Bucketed by `ScheduledAt`, not the trace's time.** The statement filters and groups on the
   run's own `ScheduledAt` (the table's partition key), so it prunes to the window's weeks and
   never reads `trace_summaries`. An online run is scheduled moments after its trace settles, so
   the day is the same in practice. Cost lands on the day it was spent.
5. **What a bucket holds.** Processed runs, errors and skips; passes over runs that answered pass
   or fail; the score sum over runs that scored; label counts; `CostUsd` summed with a count of
   runs that recorded one. A rate or mean nothing was counted for is null, never 0, and a cost no
   run recorded is null, not free.
6. **The result the list leads with** is the pass rate when any run answered pass or fail, else
   the mean score, else the label share (top 5, the rest grouped), else none.
7. **Per day over the days it could run.** Runs and cost per day divide the window's totals by
   the days since the later of the window start and the monitor's creation, never under one day.
8. **The Results tab window.** Any `[start, end)` up to 400 days, refused as invalid otherwise.
   Up to 2 days it is charted by the hour, up to 92 days by the day, beyond by the week (from
   Monday). One statement groups by bucket and `EvaluatorVersion`; the service adds the versions
   up for the whole chart and lists each version with its own totals, chart and first run. Two
   more statements give the score spread: the lowest and highest score, then counts in 10 equal
   bins of the scores within those bounds, so a score written between the two statements is left
   out instead of landing in the wrong bin.
9. **Time zones.** Buckets start at midnight (or the hour, or Monday) in the reader's zone; an
   unknown zone, or an offset such as `+03:00` (a Temporal zone ClickHouse does not take), reads
   as UTC. An hour bucket is the hour of the run's own wall clock, so it never starts after the
   run; ClickHouse computes it from the run's second and `timeZoneOffset`, since
   `toStartOfHour` floors to the UTC hour across a half-hour zone's clock change. The service walks the window from bucket to bucket with that rule, a bucket without runs
   counts zero, and a bucket a clock change put off the walk still gets its own point.
10. **Late columns.** `Origin`, `EvaluatorVersion` and `CostUsd` are read through the tenant
    target's column list (NO-HOLDS): a target an upgrade has not reached yet reads them as NULL,
    so its runs count as online, unversioned and uncosted.

11. **The `evaluate` origin ships in two releases.** `evaluationOriginSchema` is a closed enum and
    every reader parses it (the reported event, the report command, the run read), so a release
    that does not know a value fails on a run that carries it. Release 1 (this decision) adds
    `evaluate` to the enum and to the report command, and every reader classifies it as not
    online; nothing writes it. Release 2 makes the legacy evaluate route report the
    `evaluate` origin on every call, guardrail calls included. Release 2 merges only once release 1 is
    deployed everywhere it serves, including self-hosted images a release behind. `Origin` is a
    `LowCardinality(Nullable(String))` column, so neither release changes ClickHouse.

## Rationale / Trade-offs

- **`ScheduledAt` over the trace's time.** Joining `trace_summaries` gives the trace's day but
  reads every trace of the project in the window, at 1M traces a day that is the read's whole
  cost. The run's own time costs nothing extra and is the right day for cost. The difference shows
  only for runs scheduled long after their trace: retries past midnight and backfills.
- **Backfills land on the day they ran.** Phase 7's backfill writes `Origin = 'backfill'` today.
  To chart a backfill on its traces' days, it records the trace's time as the run's
  `ScheduledAt`, or the read gains a trace time column; that choice belongs to phase 7.
- **Pass rate first.** The result type lives on the evaluator version, which the read does not
  load. Reading it from the data is one rule and matches what the judge actually answered; a
  category judge with failing answers marked writes `Passed` and so reads as a pass rate, as S4's
  colour rule wants.
- **A new origin over a marker column.** A plain evaluate call is a reason a run happened, which
  is what `Origin` records, and the results read already counts only listed origins. A separate
  flag would need a column and a NO-HOLDS default for the same answer.
- **Two extra statements for the score spread.** Equal bins need the range first. A window
  function over every score would hold them all in memory; the two aggregations stay small.

## Consequences

- Evaluate calls on a monitor's slug written before the route stopped filing them under the
  monitor's id still read as online: nothing in the row tells them apart from an online run
  written before the `Origin` column. They age out of the results' windows.
- Before release 2, a plain evaluate call that named another monitor's id as `evaluator_id`
  recorded no `Origin` and read as that monitor's online run. From release 2 on, every call to
  the legacy evaluate route, guardrail or not, records `evaluate` and never counts; runs written
  before it age out.
- A report command that names an origin outside the enum is refused, never stored as
  a run without one (which would read as online).

- The old seven-day trend keeps its trace-time buckets; the new list and the old one can differ
  by a run on a day boundary. The old trend leaves with the old list.
- Latest results and clicking a bar into the trace explorer are not part of this read.
- A label share that needs the top-N cut is computed in TypeScript from the bucket's label map;
  a monitor with thousands of distinct labels carries them all through the read.

## References

- Spec: `modules/evaluation/specs/online-evaluation-results.feature`
- ADR-241 (daily cap, `cappedUntil`), ADR-243 (cost strip)
- Plan row 2.9 of the online evaluations plan (slices A6 and E9)
- `modules/evaluation/specs/evaluation-result-columns.feature` (the `evaluate` origin on a run)
