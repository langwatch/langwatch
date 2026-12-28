# ADR-277: An online evaluation is backfilled from a date by a background job over stored traces

**Date:** 2026-12-23

**Status:** Proposed

**Builds on:** [ADR-235](235-online-evaluation-query.md) (the query and its match plan),
[ADR-243](243-online-evaluation-cost-estimate.md) (the cost of one judge call),
[ADR-246](246-online-evaluation-microbatch.md) (page passes over listed traces),
[ADR-260](260-online-evaluation-conversation-level.md) (the `conversations` view),
[ADR-261](261-online-evaluation-batch-level.md) (the clock this job shares),
[ADR-275](275-online-evaluation-spend-is-checked-and-charged-on-the-gateway-ledger.md) (the budgets it
obeys).

> One line: a member picks a date, sees how many stored
> traces match and what they cost, and confirms; a job lists the project's traces from
> `trace_analytics`, checks one page of ids at a time against the evaluation's query, and sends
> those with no result from this version to the judge, below live traffic, until it is done, reaches
> the confirmed amount, meets a spent budget or is stopped.

## Context

An online evaluation judges traces as they arrive. A member who writes one today wants to know what
it says about last month. The traces are stored, the evaluation has a query, and the judge costs
money, so the job needs a count and a price before it starts and a hard stop while it runs.

The obvious read is the one the batch level uses: `keys` passes of the statement over the range.
Measured on ClickHouse 26.8 with 3 million synthetic traces over 60 days (50,000 a day), random
trace ids, merged parts and 4 threads, it does not hold:

| Read                                                     | Rows      | Data     | Memory  | Time         |
| -------------------------------------------------------- | --------- | -------- | ------- | ------------ |
| `keys` pass, 500 traces of one day (`traces` view)       | 3,000,000 | 1.50 GiB | 573 MiB | 10.2 s       |
| the same through `traces__floor`                         | 6,400,000 | 1.14 GiB | 623 MiB | 13.7 s       |
| `count` pass, 30 days                                    | 2,781,328 | 1.39 GiB | 585 MiB | 11.3 s       |
| the same through `traces__floor`                         | 5,855,072 | 892 MiB  | 609 MiB | 18.8 s       |
| list 500 traces of a day from `trace_analytics`          | 8,192     | 552 KiB  | 6 MiB   | 87 ms        |
| the next 500                                             | 16,384    | 1.08 MiB | 7 MiB   | 38 ms        |
| list 500 from `trace_summaries`                          | 350,000   | 23 MiB   | 6 MiB   | 90 ms        |
| check 500 listed ids against the query (`traces__ids`)   | 1,371,135 | 213 MiB  | 25 MiB  | 0.6 to 1 s   |
| the same ids with the day bound inside the deduplication | 350,000   | 179 MiB  | 17 MiB  | 0.2 s        |
| the last trace of 167 conversations, whole history       | 2,361,296 | 34 MiB   | 6 MiB   | 0.1 to 0.2 s |
| distinct traces over 30 days (`trace_analytics`)         | 1,501,696 | 99 MiB   | 8 MiB   | 0.5 s        |
| a sample of 1,931 traces spread over 30 days, by hash    | 1,501,696 | 99 MiB   | 9 MiB   | 0.23 s       |

The view keeps each trace's latest row before the statement's time bound applies, so one page of one
day reads the project's whole history. `trace_analytics` is ordered by project, time and trace, so
listing from it reads the page and little else. 100,000 traces are 200 checks, about 42 GiB in all.

## Decision

1. **List, then check.** Trace owns a new read, `listTraceCandidates`, a page of 500 traces of one
   UTC day from `trace_analytics`, newest first, going on after the last one. A superseded row may
   name a trace at an older time, so a listed trace is only a candidate. A page pass of the
   evaluation's conditions over those ids decides which match. The job never pages the statement.
2. **One check for the preview and the job.** Both apply the sample rate, drop the traces already
   judged and, at trace level, those a guardrail blocked before they had an output, and run the same page pass, so the number a member confirms is counted by what judges it.
   Up to 5,000 traces in the range the preview checks all of them and the count is exact. Above it,
   a sample of about 2,000, spread by the hash of the trace id, is scaled up and reads "about". When
   fewer than 5 of the sample match, the preview gives an upper bound ("fewer than 200 of 120,000").
   The preview names the evaluation's revision and version; a start is refused when they changed
   since, and the dialog counts again.
3. **Already judged.** A trace counts as judged when the evaluation's latest result on it, at the
   version that would judge it now, is a result or the evaluator's own skip. An error, a skip by
   what kept it from running (a spent cap or budget, an unconfirmed organisation, a provider not
   set up) and a result of another version do not count. The preview says when most of
   the traces have a good result of another version and are paid for again.
4. **The price.** The average cost of the evaluation's results at this version in the last 30 days;
   with none, the estimate of ADR-243 for one call. With neither the cost is unknown. A backfill
   that pays a judge always carries an amount to stop at.
5. **The job is a row.** `OnlineEvaluationBackfill` holds the range, the version, the place (time
   and trace), the counts, the spend, the amount and how it ended. A unique column names the
   evaluation while a backfill of it runs, so one runs at a time. The clock of the batch level sends
   one command per running row each minute, serialised per backfill. A deploy or a crash resumes
   from the row; a page sent twice carries the same evaluation ids and job ids.
6. **Newest first, below live traffic.** One run reads at most 10 pages, waits a second between
   them, and reads none while 100 sent traces are not settled. The sent traces wait in 4 queue
   groups per backfill, tried again or not, so at most 4 judge calls of one backfill run at once
   while a live trace has a group of its own. The range ends 10 minutes before the start, or before the quiet window at
   conversation level, so the live evaluation keeps the traces it has not judged yet.
   Its queries draw on a window of their own, 30 a minute per project, so a backfill never uses up
   the window of the live evaluation. A run the window refuses keeps its place for the next minute.
   Previews have another, 60 a minute, so a running backfill does not refuse them.
   A sent trace whose run throws, on which a live run leaves its job to its queue group, would hold
   its quarter of the backfill there. It is sent again as a job of its own instead, 8 times over
   about ten minutes, and then recorded as an error.
7. **What stops it.** The member; the amount; a spent blocking budget, named, for good; 50 errors in
   a row; the evaluation edited, turned off, deleted or on a new version; the flag off; 100,000
   traces sent; nothing read or settled for 45 minutes, counted from when the worker that runs it
   came up, so a rollback or an outage does not end it. Traces only checked have no limit, so the
   next backfill passes the ones judged before and reaches the older ones.
   The spend counts every judge call that reports a cost, also one that gave no valid verdict or
   whose result could not be recorded: that cost is added at once, before the trace is tried again.
   Each sent trace asks the row before its judge call, so a stop drops what still waits. Up to 4
   calls may be in flight when the amount is reached. A dropped trace is not counted as skipped.
8. **The judged trace.** It is sent as `executeEvaluation` with `backfill: { id, monitorRevision }`,
   pinned to the evaluator version and settings it was matched with. Its result carries the origin
   `backfill` at the trace's own time. By that origin it alerts no automation, starts no dependent
   evaluation and is not a billable event, as for topic moves; its judge cost is charged. It holds
   and counts no daily cap, does not count toward the error rate that pauses the evaluation, and its
   ledger row names the backfill, so ADR-275 leaves it out of the evaluation's daily bucket.
9. **Which evaluations.** Turned on, judging arriving traces, with a query, at trace level, or at
   conversation level over the `conversations` view. Refused, each with its reason: batch level
   (its windows are its backfill), an evaluation that runs after another one (its input is a result
   the past may not have), an evaluation without a query, which cannot be counted, and PII
   detection whose price no admin accepted (ADR-274 decision 13).
   A trace at the span cap (512 spans) is judged by no arriving evaluation, so it is not counted or
   sent here either.
10. **Retention.** The start date is moved up to the oldest day the project keeps.
11. **Flag.** The flag `release_online_evaluations_editor` gated this at first and is gone (ADR-274 decision
    14), so it holds for every project.

## Known limits

- A budget limited to one model provider stops a backfill only when the judge's settings name a
  model, as for a live run (ADR-275).
- A judge that reports no cost adds nothing to the spend, so the amount cannot stop it. The dialog
  says so, and the row limit still holds.
- A trace is counted when its judge call ends. A worker that dies between that and its commit is
  delivered again, so the trace counts twice in the progress and the spend, never fewer times: the
  amount can only stop the job early. A trace still waiting when the job reads as done is judged and
  counted all the same, and the amount, a spent budget or 50 errors in a row still stop the rest. If that trace spent the amount, its redelivery is refused: the call is
  charged and counted, and its result is lost.
- A cost is missing from the spend only when the row itself cannot be written after the judge
  answered: the database is away, or the worker dies in between. For a call that left no result, the
  failed `addSpend` is logged with its cost. A failed `settle`, for a trace that has one, is not.
- "Last ran" is the time a result was written, so a rebuild of the projection moves it. So does a
  topic move that fills in the results of past windows, as those carry the origin `backfill` too.
- A backfill checks at most 5,000 traces a minute, so passing a million already judged ones takes
  over three hours. Its place is saved after each page.
- A conversation is judged also when a guardrail blocked its last trace; only at trace level is a
  blocked trace without an output left out.
- The budget reading may be 10 seconds old, so a few calls can pass a budget as it is spent.
- An evaluation moved from preconditions (ADR-274) still answers to them at its judge call, so a
  backfill of one can judge fewer traces than its preview counts.
- Results of the last seconds before a run may not be readable yet; the ids of a page are the same
  on every send, so a trace is still judged once.
- During the deploy that introduces it, a worker of the previous release reads a backfilled trace as
  a micro-batch match. A backfill can only be started from the new release.
- "Judge everything again", the batch level, the API and the CLI are left out of this version.

## Rationale / Trade-offs

Listing from `trace_analytics` moves the cost from the listing to the checks, which touch only the
listed ids; the price is a check for traces that will not match. A query that matches one trace in a
thousand reads the same pages as one that matches all, at about 200 MiB a page, one page at a time.
Counting settled traces on the row costs one Postgres write per judged trace, at most a few per
second, and it is what lets the amount stop the job exactly where a member put it. Keeping the
job's own clock would add a pipeline; the batch clock already ticks once a minute.

## Consequences

- One Postgres table, owned by evaluation, and one read of its running rows per minute.
- The trace module gains one listing, one count and one sample over `trace_analytics`.
- A rollback leaves a running row unread; it goes on when the release returns.

## References

- Specs: `modules/evaluation/specs/online-evaluation-backfill.feature`,
  `modules/monitor/specs/online-evaluation-backfill-screens.feature`,
  `modules/trace/specs/trace-candidates.feature`
