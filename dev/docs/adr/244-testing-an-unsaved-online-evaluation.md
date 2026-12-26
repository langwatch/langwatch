# ADR-244: Testing an unsaved online evaluation runs it on a few matched traces and reports nothing

**Date:** 2026-12-13

**Status:** Accepted

> One line: behind `release_online_evaluations_editor`, `evaluations.testOnlineEvaluation` runs a
> draft online evaluation on at most 10 traces of the last 7 days its query matches, as the
> member: a `keys` pass, a `page` pass for the variables, then the draft evaluator through the run
> path online runs take. Nothing is reported, no cap counts it, and each priced call is a `Cost`
> row of the new type `EVALUATION_TEST`.

## Context

- The online evaluation editor (plan row 2.1) needs a "Test it" panel: before saving, show what
  the draft would say about real traces, and what it costs.
- ADR-235 stores the query as one LangWatchQL statement with no LIMIT and no time bound; the
  runtime adds both per run. Analytics already runs a stored statement as fixed passes (`keys`,
  `page`, ...) for Instant Evals, and hydrates app-function columns on a page.
- `EvaluationApi.runEvaluator` runs one evaluator on data the caller holds and reports nothing,
  but it routes as a guardrail or the evaluate API does: no TypeScript LLM judge (ADR-238), no
  decision questions (ADR-240), no code engine checks (ADR-242).
- Every online run writes a `Cost` row of type `TRACE_CHECK`, and the daily cap (ADR-241) counts
  online spend per monitor.

## Decision

1. **One mutation, as the member.** `evaluations.testOnlineEvaluation` takes the draft (level,
   query, evaluator type, settings, engine, optional workflow and saved version) and a limit of
   1 to 10 traces (default 5). It declares `evaluations:manage` and `traces:view`, spends and may
   run code. The passes run as the member through `AnalyticsApi.resolveRunCaller`, so their
   content protections apply. With the flag off it answers 403 `online_evaluation_test_unavailable`.
2. **Trace level only, for now.** A conversation or batch draft, a query `describeQuery` refuses,
   a statement that does not select `TraceId`, or one with no named variable is a 422
   `validation_error` with the issues on their fields, before any trace is read.
3. **A pass may carry a window.** `LangWatchQLPassInput.window = { fromMs }` cuts every view the
   statement reads at its time column, with the same rewrite an aggregate's member windows use
   (`scopeLangWatchQL`). A windowed pass is bounded, so the required time range does not refuse
   it. The test reads the last 7 days unless the member picks another range, of up to 90 days.
4. **Keys, then page.** A `keys` pass asks for limit + 1 trace ids (the extra row says whether
   more matched); a `page` pass over those ids, hydrated with the statement's app-function calls,
   gives each trace its variables by the names the query selects. A test with no picked range, and
   a batch draft's latest closed window, order keys by trace id, so the traces are a spread of the
   window, not the newest. A picked range, in a test, a preview or a backtest, names
   `newestSinceMs`: newest first by each trace's own time, over the last day and then the whole
   range when the day held too few. A picked range is cut to the days the project keeps its traces.
   A statement may return several rows for one trace (an `arrayJoin`); the test keeps distinct ids
   and reads on after the last key, for up to 3 pages, then answers with what it has and says more
   matched.
5. **The online run path, minus reporting.** Each trace runs through
   `EvaluationVerdictRunService.runDraft`, which hands `executeForData` a monitor run with the
   draft's engine and no trace, so the TypeScript judge, decision questions and code checks apply
   while the flag is on, failing answers are applied, and no Instant Evals verdict is kept. The
   data is shaped with `getEvaluatorDataForParams`, as the evaluate API shapes it. An inline code
   draft that carries its code (`draft.code`) runs that code, saved or not, in the sandbox saved
   code runs in; one without it runs the code of its saved evaluator version.
6. **Bounded.** At most 50 traces, 10 calls at once, 60 seconds in all, counted from the request
   so the reads use the same budget: a read still running at the deadline refuses the test as
   `query_timeout`. A trace not started by then is skipped as out of time; a
   call still running answers as out of time at once and is handed the aborted signal. The LLM
   judge passes it to the provider call, and a workflow evaluator passes it through
   `WorkflowApi.run` to the engine call, which it aborts. On a per-project Lambda engine that
   aborts only the wait: an accepted invocation runs on to the function's own timeout and may
   keep calling providers until then. A call's cost is known only from its
   answer, so a stopped call writes no cost row; a call that answers before it is stopped still
   writes its row. The answer's total holds the calls that answered in time; `hasLateCosts`
   says a call still running at the deadline may write a row after it. A provider failure or a handled refusal on
   one trace is that trace's error with its reason; any other throw, shaping its data included,
   answers a logged reference.
7. **Cost, never reported.** Each priced call is one `Cost` row: type `EVALUATION_TEST`, reference
   `PROJECT` and the project id, the evaluator type as its name, the trace and member in
   `extraInfo`. A row that cannot be written is logged and the verdict still answers. The test
   reports no result, fires no action and writes nothing the daily cap reads: its counter is
   held only on the online run path, and its seed sums only a monitor's `TRACE_CHECK` rows
   carrying `daily_cap_day`.
8. **Expand only.** `ALTER TYPE "CostType" ADD VALUE IF NOT EXISTS 'EVALUATION_TEST'`. The
   previous release cannot read such a row; none exists until a member tests a draft. Releases from
   3.36.0 know the value; an older one fails to read a cost list that holds such a row.

9. **Preview, then pick.** `evaluations.previewOnlineEvaluationTest`, a query with the test's
   permissions, takes the query and a limit and makes the test's reads alone (flag, refusals,
   window, deadline, keys and page passes as the member), answering each matched trace's
   variables; it calls no judge and writes no cost, so the editor lists the traces before any
   spend. A test may then pass `traceIds` (1 to 50): it skips the keys pass and reads those ids
   through the statement with the page pass, so only the ones the query still matches in the
   window are judged.
10. **Backtest, rows, and topics.** Three more mutations judge a draft with nothing reported, all
    under `evaluations:manage`, the 60 second deadline and 10 calls at once. Each request runs on
    at most 50 items; a backtest takes 20 by default. The editor offers up to 100: a preview lists
    up to 100 traces, a dataset is read by `page`, and either is judged 10 at a time over several
    requests.
    - `evaluations.backtestOnlineEvaluationOnTraces` also asks `traces:view`. It reads the newest
      matches of a window of up to 90 days. For a saved evaluation it sets each verdict beside the
      one its current evaluator version stored since the evaluation runs that evaluator
      (`Monitor.evaluatorSince`).
    - `evaluations.backtestOnlineEvaluation` also asks `datasets:view`. It reads each variable from
      a dataset column and compares the verdict with an optional expected column. Its `Cost` rows
      name the dataset and the row in place of a trace.
    - `evaluations.testEvaluator` also asks `traces:view`. It judges the 1 to 50 rows the caller
      sends, each with its variables, an optional expected answer and the id of the trace it was
      read from. An LLM judge also gets that trace's files, read as the member (ADR-238); a trace
      that cannot be read is that row's error. Its `Cost` rows name the row.
    - Before the first call of a request, a test, both backtests and a test of rows ask the gateway for the
      project's blocking budgets (ADR-275), as an online run does, and answer 402
      `online_evaluation_test_budget_spent` naming the spent one. A draft has no daily cap, a draft
      that calls no model asks nothing, and a gateway that cannot answer lets the calls through.
    - A test of a topic clustering draft groups up to 100 traces of the window at once and writes
      one `Cost` row. Such a draft cannot be backtested.

## Rationale / Trade-offs

Running the statement through the same passes the micro-batch runtime will use shows the user
exactly the rows and variables the query selects, including ClickHouse-only variables, without a
second variable path. Routing through `executeForData` with a draft monitor reuses every engine
rule of an online run without the receipt, the report or the cap. Requiring `TraceId` in the
selection keeps the pass wrappers fixed instead of rewriting the user's projection.

A code call on a per-project Lambda is not cancelled engine-side when a test runs out of time.
The Lambda Invoke API has no operation that stops an accepted invocation: aborting the request
only stops the wait, and the function runs until it returns or reaches its own timeout. The
other levers do not fit. Setting the function's reserved concurrency to 0 throttles new calls
for the whole project, online runs included, and leaves the running one alone. Asynchronous
invocation cannot be cancelled either and would lose the answer the test shows. Killing the
user code from inside the function would need a cancel channel into nlpgo per call, for a test
bounded by 60 seconds. The engine call is therefore left to finish, bounded by the function's
timeout, and `hasLateCosts` already tells the editor that a call was still running at the
deadline.

## Consequences

- The editor writes `SELECT TraceId, ...` so a query can be tested and paged.
- `Cost` sums by organization count test spend as spend, under its own type.
- A conversation-level test and backfill (plan rows 7.1 and later) build on the same pieces.

## References

- Specs: `modules/evaluation/specs/online-evaluation-test-it.feature`,
  `modules/evaluation/specs/online-evaluation-backtest.feature` and
  `modules/evaluation/specs/evaluator-test-on-rows.feature`
- ADR-235 (the query), ADR-238 (LLM judge), ADR-240 (decision questions), ADR-241 (daily cap),
  ADR-242 (code engine)
