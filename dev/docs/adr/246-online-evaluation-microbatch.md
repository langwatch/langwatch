# ADR-246: A trace-level plan that needs ClickHouse runs as a one-minute micro-batch per project

**Date:** 2026-12-13

**Status:** Proposed

**Amended by:** [ADR-254](254-online-evaluation-dependent-runs.md) decisions 0, 1, 2 and 3: a plan
with `runsAfter` is queued when the result it reads lands, not on arrival (decision 1); the queue
holds slots, the trace id or the trace and a dependent run's id (decision 2); the three ticks such
a plan waits start when that result lands (decision 5); and a matched run's job id is its slot
(decision 6).

> One line: behind `release_online_evaluations_editor`, a settled trace whose monitor's plan
> runs on the micro-batch is queued per monitor in Redis instead of dropped; a global 60 second
> tick sends one run per project with queued traces, which checks up to 1,000 traces per pass with
> one `page { traceIds }` pass of the monitor's stored statement, sends `executeEvaluation` for
> each matched trace with the variables the statement selected, and checks a trace that is not
> projected yet again on the next tick, up to 3 ticks.

## Context

ADR-239 checks a trace-level match plan in memory on the arriving trace, in the trace filter
language. A condition that language cannot say (a text search, a custom SQL condition, span
details beyond one span name, a condition on another monitor's result, a filter past 20 nodes),
or a variable the arriving trace cannot fill, moves the plan to `microbatch`, and the arriving
trace drops it with no run. The plan (row 3.1) decides that a custom condition at trace level runs
on every plan as a per-project micro-batch every minute, and that its judge spend counts in the
daily cap (ADR-241). The editor already writes text searches, and Test it (ADR-244) already reads
a draft's matched traces and variables through analytics' `keys` and `page` passes.

## Decision

1. **Queue on arrival.** With `release_online_evaluations_editor` on, the
   preparation of an arriving run whose monitor
   holds a version 2 micro-batch plan at trace level queues the trace and drops the run with no
   event, after the settle delay, the command's dedup, the confirmed-organization check and
   sampling, so the queue holds only traces that would be judged. The entry keeps the command's
   trace fields without the captured input and output, keyed by trace id; a trace already queued
   for the monitor keeps its first entry. With the editor flag off, the plan is dropped on
   arrival as ADR-239 says.
2. **Redis layout.** Per project, one hash slot (`evaluation:microbatch:{<projectId>}:*`): the
   set of monitors with queued traces, and per monitor a sorted set of trace ids by when they were
   queued plus a hash of their entries and tick attempts. A global sorted set lists the projects
   with queued traces. Every key lives 24 hours past its last write: enqueue, retry and a
   settlement that lists a project again each set the expiry of the keys they write. A monitor
   holds at most
   100,000 queued traces; past that a trace is not queued and the drop is logged.
3. **One global tick, one run per project.** A scheduled process manager on the global
   `evaluation_microbatch` pipeline wakes every 60 seconds and records one intent per wake. Its
   handler reads the queued projects and sends `runOnlineEvaluationMicrobatch` per project, with a
   dedup id of the project and the wake that holds after the run is taken, serialised per
   project, so one slow project does not hold up another and two ticks never run one project at
   once. The command records no event.
4. **The run.** For each monitor of the project: a monitor that is gone, off, not at trace level,
   without a query, or whose plan no longer runs on the micro-batch has its queue cleared and runs
   nothing. Otherwise the run takes the oldest 1,000 traces, runs the stored statement as a `page`
   pass over them as the project (`resolveApiKeyRunCaller`,
   `resolveSavedBackgroundQueryProtections`), hydrated with its app-function calls, inside a
   window that opens three days before the earliest queued trace,
   and sends `executeEvaluation` for every trace a row came back for. Up to 10 passes per monitor
   and run, so a monitor drains up to 10,000 traces a minute. A pass refused for naming more
   conversations, traces or spans than one hydration may read is read again in passes sized to
   that cap; a pass refused for its read budget or result size, or whose rows were cut at the
   hydrated-bytes ceiling, is read again in halves. A cut page is never settled, since a trace
   past the cut is not a non-match. The statement must output `TraceId` as its own column, since the page pass
   finds its rows by it; a micro-batch plan without one is refused when saved
   (`query_trace_id_missing`). A matched trace whose send fails stays queued holding its matched
   command, with the ticks it had, and that command is sent on the next tick without a new match.
   A pass that cannot ask at all, because the project is past its per-minute LangWatchQL limit
   or its caller cannot be resolved, stops the project's run: its traces stay due with no tick
   counted, and the next tick tries again.
   A project whose flag reads off, or cannot be read, keeps its queues until they expire: the
   flag can come back on within that time, so off does not mean delete. A flag store that fails
   a read answers the default, on, so the project's traces keep being judged. A read that throws,
   such as a failed lookup of the project's organization, counts as unreadable: the queues wait and
   judge on a later tick, except the entries that expired meanwhile, which are not judged.
5. **Not projected yet.** A trace no row came back for is checked against `trace_summaries`
   (`TraceApi.findExistingTraceIds`). A trace that exists did not match and leaves the queue,
   unless the plan reads another monitor's result, whose run may not have landed yet. A trace that
   does not exist, or a plan that reads another monitor, stays for the next tick; after 3 ticks it
   leaves the queue, logged. A pass that throws counts one tick against each of its traces, so a
   statement that keeps failing is not retried for ever.
6. **The matched run.** The sent command carries `microbatch` with the variables of the trace's
   first row, when the plan selects any. Its job id is the trace and the monitor under its own
   prefix, and it keeps the arriving run's evaluation id, so a tick that resends a trace runs the
   judge once through the receipt's operation key. Preparation, with both flags still on and the
   plan still on the micro-batch, reads the command as matched: it skips the preconditions and the
   in-memory match, and the evaluator reads the carried variables as Test it hands them: both
   go through one rule (`evaluatorDataOfVariables`), which keeps a selected empty string. A plan
   without variables keeps the monitor's own mappings. Variables over 256 KB end as a reported skip
   naming why. The run then takes the online path: the daily cap hold (ADR-241), the receipt, the
   reported event.
7. **Flag.** `release_online_evaluations_editor`, per project or organization, also read by
   the editor: on, the condition form offers a custom condition (SQL over the traces view), and
   What to evaluate says when the query runs once a minute.

8. **A match is judged by the revision it was matched at.** The run reads the monitor once per
   tick, with its evaluator at its label or the latest, and the sent command's `microbatch` names
   that evaluator and version (`evaluator: { id, version }`, null with no evaluator) and carries
   the monitor's settings (`parameters`). The match is judged with those settings, since a Save of
   a new judge resets them, and, when the monitor runs a newer version by the time the command is
   prepared, with the matched version's type, config and engine, read through
   `EvaluatorApi.getById`. Whether the match still runs on the micro-batch is decided by the
   monitor as saved now; whether it reads variables or mappings is decided by the version that
   judges it. It is not sampled again, as it was sampled when queued. A run judged at an older
   version does not count toward the monitor's error rate, so it cannot pause the revision that
   replaced it. The statement has no version of its own: a match keeps the variables its
   statement selected. The match is dropped, logged with its reason and reported as skipped only
   on a retry, when the online evaluation was turned off since, runs another evaluator (or none,
   or one where it had none), or the version can no longer be read (the evaluator was archived or
   deleted). A command that names no evaluator was sent by a release before this decision and is
   judged with the current version and settings. One sent successfully is judged within a tick;
   one whose send failed stays queued with its payload and is sent again on later ticks without a
   tick counted, so it can outlive the rollout by more than a tick until a send succeeds.

## Rationale / Trade-offs

Queueing after preparation's sampling and settle reuses every guard the arriving run has, and a
page pass over trace ids is the same read Test it shows the member, so what the editor shows is
what runs. One global wake with a command per project keeps idle projects at zero cost: a project
with nothing queued is never read. The cost is about 1,440 page queries a day per monitor that
receives traffic, plus an existence read when a pass leaves traces unmatched, and results that
arrive about a minute later than streaming ones. Carrying the variables in the command adds the
row to the queue payload; captured input and output already ride on every arriving command, and
the cap keeps one command bounded.

## Consequences

- Plans with a text search, a custom condition or another monitor's result now judge traces with
  the flag on; their spend counts toward the daily cap like any online run.
- Queued entries hold trace ids and the trace's thread, user, customer and labels for at most 24
  hours.
- A rollback leaves queued entries to expire; a sent micro-batch command read by the previous
  release is dropped as a micro-batch plan on arrival.
- Dependent evaluations (plan row 3.4) still need a subscriber on the reported event; here a plan
  that reads another monitor only waits up to 3 ticks.

## References

- Specs: `modules/evaluation/specs/online-evaluation-microbatch.feature`,
  `modules/monitor/specs/online-evaluation-editor-what-to-evaluate.feature`
- ADR-235 (the query and the plan), ADR-239 (trace matching), ADR-241 (daily cap), ADR-244 (Test it)
