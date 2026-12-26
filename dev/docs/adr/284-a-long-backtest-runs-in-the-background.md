# ADR-284: A long backtest runs in the background on its own pipeline

**Date:** 2026-12-24

**Status:** Proposed

> One line: a backtest of more than 100 rows is an event-sourced run the worker judges **one page of 10 at a time**; each row is **claimed in ClickHouse before its call**, so a page delivered twice never pays twice, and the budgets are asked before every page.

## Context

- Backtest runs an unsaved online evaluation on past traces or on a dataset. Up to 100 rows, the editor sends the requests itself, page by page. Closing the page ends the run.
- Members asked for more rows than they want to wait for: 200 traces, or up to 1,000 dataset rows.
- The work costs the customer money. A worker can be restarted half way through a page, and the queue delivers at least once.
- The draft holds the customer's prompt, and a verdict's reasoning quotes the customer's text. Both must follow the project's retention and go when a trace is erased.

## Decision

1. **One pipeline, `evaluation_backtest`, in the evaluation module.** The run is an aggregate with four facts: started, page judged, stop requested, finished. A process manager asks for page 1, and for the next page only once the last one is recorded. A page is judged by the same services a short backtest uses; there is no second runner.
2. **A page is 10 rows**, one batch of calls inside a test's own deadline.
3. **A row is claimed before it is paid for.** The page writes its rows to `evaluation_backtest_rows` as claimed, then calls the evaluator, then writes the verdicts. A page that comes back and finds rows calls nothing: judged rows are counted, and rows still claimed end as an error that says the run was interrupted. We prefer a row without a verdict to a row paid for twice.
4. **A cost is written once.** The id of a row's `Cost` record is made from the run and the row, and its type is `EVALUATION_TEST`, as for every test.
5. **Budgets are asked before the start and before each page** (ADR-275). A spent budget ends the run as stopped, with the budget's name and when it resets. The rows judged so far stay. A page under way finishes, and the ledger shows a finished call about a second later (ADR-275), so a run can pass a budget by a page or two. A live run on a 0.02 USD budget ended at 0.0236 USD.
6. **Events hold ids, verdicts and costs, never text.** Reasoning, the row's excerpt and the expected answer are only in the rows table. The start event holds the draft, so the event log keeps it for the project's retention, as it does for other settings.
7. **The run's row is a projection** in `evaluation_backtests`. The run and its dataset rows carry the project's trace retention. A trace's row is kept only for what is left of its trace's own retention, so its text goes when the trace does. A retention change applied to stored data counts from the backtest again. Erasing a trace erases its rows, and the rows of an archived or erased trace are left out of every list and count.
8. **A run always ends.** With no judged page for 15 minutes the process ends it as failed, or as stopped if a member had asked. If no worker comes back at all, a run with no change for 30 minutes reads as failed.
9. **Stop takes effect before the next page.** The stop is checked again just before the rows are claimed, so a page still reading its rows judges none. A page past that point is kept, because its calls are paid for.
10. **Permissions.** Starting needs `evaluations:manage`, `traces:view` and `datasets:view`; stopping needs `evaluations:manage`; reading needs `evaluations:view`. Costs and captured text are hidden from a member who may not see them on the traces themselves: a verdict can quote a tool call, so the text also needs tool calls to be visible, and a trace that started before the plan's cutoff shows none.
11. **The editor asks first and polls.** Above 100 rows a dialog shows the expected cost. The pane reads the run every 3 seconds while it is active, and finds the evaluation's latest run of the last day after a reload, finished or not. A run on a new evaluation is found by the member who started it, also after they save the evaluation with the same query and judge. A run carries the draft it judged with, so the pane says when it is another draft's.

## Alternatives

- **Keep it in the browser and raise the limit.** Nothing new to store, but the run dies with the tab and a member has to wait with it open.
- **Save a run as an experiment.** The experiment runner judges a saved evaluator over a dataset. It has no past traces, no unsaved draft and no stored verdict to compare with, and it would list every try beside real experiments.
- **Progress in Redis.** Fast, but a restart loses it, and run data would sit outside retention and erasure.

## Consequences

- Rows of one run are judged one page after another, so 1,000 rows take 100 pages. With a judge that answers in 2 seconds that is about 4 minutes.
- A worker stopped inside a page leaves up to 10 rows without a verdict. The member can run the backtest again.
- The two tables are not in the LangWatchQL catalogue.
- "Your traces" in Test it still judges its listed traces with the editor's own requests; each request asks the budgets, as before.
