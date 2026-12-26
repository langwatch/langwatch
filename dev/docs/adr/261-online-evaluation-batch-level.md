# ADR-261: A batch-level online evaluation judges each closed window of its schedule

**Date:** 2026-12-18

**Status:** Proposed. [ADR-275](275-online-evaluation-spend-is-checked-and-charged-on-the-gateway-ledger.md) replaces parts of decisions 6 and 7: an item skipped with `budget_exceeded` counts as capped like `daily_cap_reached`, an evaluation can be recorded as stopped more than once a day, and its stopped mark is cleared once a run has budget again.

**Builds on:** [ADR-235](235-online-evaluation-query.md) (the query, the level and the schedule),
[ADR-241](241-online-evaluation-daily-cap.md) (the daily cap),
[ADR-246](246-online-evaluation-microbatch.md) (the one-minute clock and its page passes),
[ADR-260](260-online-evaluation-conversation-level.md) (the `conversations` view).

> One line: behind `release_online_evaluations_editor`, a one-minute clock finds each batch-level
> evaluation's windows that closed, and one command per evaluation and window counts the matching
> items, pages them with `keys` passes bound to the window, reads their variables with `page`
> passes and sends each to the judge as an online run on its trace; the daily cap stops the paging
> and the window reads "Capped, N of M judged".

## Context

ADR-235 stores a batch level and a schedule (`{ cron, timezone, windowDays }`) and lets a batch
statement read the period parameters `{dashboard_context_period_start}` and
`{dashboard_context_period_end}`, but nothing ran a batch: the trace trigger leaves batch monitors
out, and the editor showed Batch disabled. Plan row 5.2 asks for a schedule per batch evaluation,
`keys` passes over `[period_start, period_end)`, previous windows run at once, and the cap stopping
a window as "capped, N of M judged". Rogerio's rules: no new trace columns, Test it works at every
level, customer copy says traces or conversations, never "runs".

## Decision

1. **The window.** A window is the time from the schedule's previous cron slot to the slot that
   just passed, in the schedule's time zone. The editor offers every hour, every day and every
   week, written as cron. A new batch starts at the hour (and weekday) it was set up, so batches
   do not all run at midnight; the member can move both. `windowDays`, which the editor offers too,
   sets the window's length back from the slot instead. A window longer than the time between
   slots overlaps the next one, so an item is judged in each; the editor says so next to the
   estimate, which counts each item once. Analytics passes take a `timeWindow`, which binds the
   period parameters exactly as a dashboard binds them; the runtime never rewrites the statement.
2. **The statement.** At batch level the statement reads `FROM traces` (one item per trace) or
   `FROM conversations` (one item per conversation, keyed by its latest trace), must output
   `TraceId` (and `ConversationId` over conversations), and its WHERE's own AND chain must bound a
   column from below by the period start and from above by the period end
   (`batch_query_needs_period`; the lower bound may reach back for a baseline, such as the start
   minus 28 days), so every pass is bounded by its window. A conversation belongs to
   the window its latest trace falls in: the view's upper bound filters the grouped `LastTraceAt`.
3. **The clock, not a process per evaluation.** A scheduled singleton on the global
   `evaluation_batch` pipeline wakes every 60 seconds, lists the enabled batch evaluations that
   have a query and a schedule (`MonitorApi.listBatchSchedules`, one cross-project read), reads the
   end of each one's latest window, and sends `runOnlineEvaluationBatchWindow` for each window due,
   serialised per evaluation, its dedup id the evaluation and the window's end. The plan asked for a
   process manager per evaluation. A per-evaluation instance would need monitor to record a fact on
   every save and evaluation to configure the instance from it; a lost fact leaves an evaluation that
   never runs. Reading the monitors as saved each minute is level-triggered: an edit, a pause or a
   new schedule takes effect on the next tick with nothing to configure. The serialised command is
   the per-evaluation process: one window at a time, in order.
4. **Previous windows.** A new evaluation runs its latest closed window at once, so the member sees
   results a minute after saving. After a gap (the worker down, the evaluation off, the flag off)
   the closed windows since its latest one run at once, oldest first, at most 7; older ones are
   left out, so turning an hourly evaluation back on after a month does not judge 720 windows.
5. **One window.** The command claims the window (a row per evaluation and window end), then runs a
   `count` pass (up to 100,000) for how many items match, then `keys` passes of 1,000 traces or 200
   conversations, each followed by a `page` pass for the variables. The keys passes page in
   `spread` order, `(cityHash64(row id), row id)`, each going on after the last row in that order,
   so the items read are a sample spread over the whole window, and the same items on every read
   of it. Every row is sent as `executeEvaluation` on its trace, carrying its variables and the
   window, and is judged as an online run. A window judges at most 10,000 items and then reads
   "Limited, N of M judged"; under id order a capped window judged only the ids that sort first,
   which is its first hours when ids carry a timestamp. Every count, keys, conversations and page
   read counts against the project's LangWatchQL limit. A
   window that has not read yet, or whose caller cannot be resolved, is released for the next tick
   when refused; one that began reading waits for the limit and goes on after its last page, at
   most 10 minutes in all, then is released. Any other failure records the window as failed with
   what it matched and sent so far; it is not retried, and the next window runs on its own slot.
   Each tick also records as failed the windows of the listed evaluations still running after an
   hour, whether or not a new window is due.
6. **The cap.** The daily cap named here is now one of the budgets [ADR-275](275-online-evaluation-spend-is-checked-and-charged-on-the-gateway-ledger.md) asks; the rest stands. Before each page the command asks the daily cap (ADR-241) whether the evaluation
   has budget left today. When it has none, the paging stops and the window is recorded as capped,
   with the items sent and matched; the probe that finds the day spent records the capped fact as a
   refused judge call does. A query engine calls no judge, so its windows skip the probe. A sent
   item the cap refuses at its own judge call is a skipped run with reason `daily_cap_reached`, as
   at any level.
7. **N of M.** The window row keeps matched (M), sent, the status and the error. The judged,
   capped, skipped and failed counts are read from the runs themselves: each batch item's run
   records its window's end in `evaluation_runs.BatchPeriodEnd` (goose 00147, nullable, no
   backfill), and the batches read counts the runs of the listed windows in one grouped statement:
   per window each trace once, as its latest run across evaluation ids, so a replay or a resend
   after a released window counts once. A run skipped with reason code `daily_cap_reached` counts
   as capped, any other skip as skipped, before or after the judge call; only a run that ended
   with an error counts as failed. "120 of 312 judged" is that judged count over matched. A lost
   write elsewhere cannot change the counts: they are the results. A window none of whose runs
   carries it reads 0: its runs have not landed yet, seconds behind, or were written before the
   column. Runs follow the project's retention and the window row does not, so a window that sent
   items, finished at least 7 days ago (the shortest retention) and has no run left reads
   "312 of 312 sent, results no longer kept" instead of 0 judged. A window whose worker stopped is stored as `crashed` and shown as failed with "Took
   longer than an hour"; only a crashed window may run again (ADR-266). `BatchPeriodEnd` stays out of the LangWatchQL
   `evaluations` view, like the judge token columns.
8. **The judged run.** A batch item is judged with the variables it carries, never sampled (a batch
   judges what it matched; the cap bounds what it spends), never queued for the micro-batch, and
   dropped when its evaluation left batch level or the flag is off. Its result lands in
   `evaluation_runs` on its trace like any online run, so the list and the Results tab read it.
9. **Test it.** At batch level Test it binds the latest closed window of the draft's schedule (a
   day when the draft has none) and reads a few of its items, as at the other levels.
10. **Flag.** Everything above reads `release_online_evaluations_editor`.
11. **Late traces.** A window is read once, just after it closes, so a trace that reaches us later
    was in no batch. Each window stores up to when its late traces were judged (`lateReadAt`), its own
    claim at first. When a window is due, and is claimed, the run first takes the recorded windows
    not judged up to three days (`LATE_TRACE_LIMIT_MS`) past their end, and asks trace for the
    traces stored since each one's mark (`TraceApi.findLateArrivals`, one read of
    `trace_summaries`, at most 100,000 traces). Only a window it finished gets a new mark, so traces
    a spent cap or a failed read kept out are judged by the next run that can, for up to 70 days.
    A full read that stops inside a window stores its last trace id and when that read began, and
    so does one the query limit stops, with the last id of the last page it read
    (`lateAfterTraceId`, `lateSinceAt`); the next run goes on after that id, and the window's mark
    then becomes when the first of those reads began, so what arrived meanwhile is still found.
    Each is judged in the window that holds its stored date (`trace_summaries.OccurredAt`, the date
    the window's own query reads), unless that window already has a run of it, and the
    window's matched and sent grow by it; its status, times and settled fact stay. The window names
    the late items its counts hold (`lateItems`, a trace or a conversation), before they are sent, so
    one whose send fails is sent by the next run and one sent twice counts once. A late item the
    judge then skipped on a spent cap or budget has a result, so once a run has sent its due windows
    it looks up the ones whose latest result is such a skip and sends them again, under a job id of
    that day, for as long as their window ended in the last 70 days. Sent last, they
    queue for the day's cap behind the due windows' items, and a failed lookup holds up nothing else.
    On a schedule with several windows a day only the run of the UTC day's last slot sends them,
    meant to leave the cap to the day's other windows; a daily or weekly one sends them
    after every window. Limits: a trace judged after midnight UTC uses the new day's cap, a last
    window caught up after the next slot opened does not send them, and an evaluation that spends
    its whole cap every day never sends them and they are dropped after 70 days. If that run does
    not happen, they wait for the next day's. The order is that
    of sending: jobs run side by side, so near a spent cap a few may be judged first. A run that
    stops before them leaves them to the next run that sends refused traces. What the window's own
    run sent is not sent again. Only the late traces are read again, never the whole window, so a
    capped window's unread items stay unread. A conversation is judged again only when its latest
    trace is the late one; its new result replaces the one it had in the window's counts. A window
    stores whether it counts conversations or traces (`byConversation`), so its counts and its late
    items keep that unit when the evaluation later reads the other; one an older release recorded
    counts traces. The list and the Results tab count an item once per window too, at its latest run
    and in the window's unit, and add up the cost of every run. The analytics charts do not: score
    and pass rate read only processed runs, so a refused resend is not in them, but "Total
    evaluations" counts every run whatever its status and the skipped bar of "Online evaluations"
    counts every skipped one, so both grow by one with each resend the cap refuses again. The daily
    cap, the budgets and a window's 10,000 items hold. A failed or running window takes none, and
    topic clustering takes none, as it groups a whole window at once. A weekly evaluation therefore
    judges a late trace with the next week's window.
12. **The result's date.** A batch item's reported event occurs on its window's last millisecond, so
    its result, rollup and retention are on the day it is about, late or not. An older release
    dated it when it was judged, so readers bound a window's runs from that millisecond on.

## Rationale / Trade-offs

Paging inside one command keeps the window's progress in one place and reuses the passes Test it
and the micro-batch already use; the price is a long command for a large window, bounded at 10,000
items. Counting from the runs, rather than a tally beside them, means the numbers a member reads
are the results the Results tab shows; the price is one nullable column on `evaluation_runs` and
one grouped read per page of windows, bounded below by the last millisecond of the earliest window
(where its runs are dated, item 12). Neither write goes to Postgres per judged item; the window
row stays the durable record of what was matched and sent. Binding the period parameters, rather than
scoping every view, keeps a statement free to read before its window (a 4-week baseline).

## Consequences

- One Postgres read of the batch monitors per minute across projects, and one of their latest
  windows.
- A window row per evaluation and window (`OnlineEvaluationBatchWindow`), owned by evaluation.
- One nullable column, `evaluation_runs.BatchPeriodEnd`, written only on batch items' runs.
- A rollback leaves batch monitors unrun again; the window rows stay and are read again on return.
- Plan row 5.3 (batch results as an automation subject) is ADR-263.

## References

- Specs: `modules/evaluation/specs/online-evaluation-batch-level.feature`,
  `modules/monitor/specs/monitor-query.feature`,
  `modules/monitor/specs/online-evaluation-editor-batch-level.feature`
- Plan row 5.2 of the online evaluations plan
