---
name: lwql-charts
user-prompt: "Build a chart from a question and put it on my dashboard"
description: Author a saved analytics chart from a plain question and place it on a dashboard. Discovers the LangWatchQL analytics schema, writes and test-runs the SQL, saves it as a chart with a Vega-Lite specification, and places it where the team already looks. Use when asked to build, save, run, or dashboard a metric or chart.
license: MIT
compatibility: Requires the `langwatch` CLI with a valid `LANGWATCH_API_KEY`, and a project with LangWatchQL analytics enabled. Works with Claude Code and similar coding agents.
exclude-when-flag: release_dashboards
metadata:
  category: recipe
---

# Author a Chart and Place It on a Dashboard

Turn a question ("how many traces per day?", "cost by model this week") into a saved chart that keeps updating on a dashboard. The loop is: **discover the schema → write and test-run the SQL → save the chart → place it**.

## Prerequisites

LangWatchQL analytics is switched per project. If any chart command answers with error code `lwql_not_enabled`, the feature is off for this project — tell the user, do not retry.

## Step 1: Discover the schema before writing any SQL

Never guess dataset or column names. The schema command lists every dataset your credentials may query, each column's type and description, and a runnable example query per dataset:

```bash
langwatch chart schema -f json
```

Read the datasets, their grain, their time column, and which columns are `available` to you. Saving validates the SQL against the analytics policy and the specification against the chart policy — it does not check that every column exists, so SQL naming a wrong column saves fine and only fails when the chart runs. Writing SQL against the schema you just read, then test-running the chart right after saving it (Step 3), is what catches a bad column before anyone sees it on a dashboard.

## Step 2: Write the SQL, using the reserved period parameters

A chart that should follow the dashboard's period selector declares the reserved bound parameters instead of hardcoding dates:

- `{dashboard_context_period_start:DateTime}` / `{dashboard_context_period_end:DateTime}` — the surface's period, half-open `[start, end)`
- `{dashboard_context_granularity_seconds:UInt32}` — the surface's datapoint step, in seconds

```sql
SELECT
  toStartOfInterval(OccurredAt, INTERVAL {dashboard_context_granularity_seconds:UInt32} SECOND) AS bucket,
  count() AS traces
FROM traces
WHERE OccurredAt >= {dashboard_context_period_start:DateTime} AND OccurredAt < {dashboard_context_period_end:DateTime}
GROUP BY bucket
ORDER BY bucket
```

Your own parameters (`{since:DateTime}`, `{model:String}`, …) get their values from `--param`; never pass a value for the reserved `dashboard_context_*` names.

## Step 3: Save the chart, then prove it runs

```bash
langwatch chart create \
  --name "Traces per day" \
  --sql-file query.sql \
  --spec-file spec.json \
  -f json
```

`spec.json` is a Vega-Lite specification reading from `{"data": {"name": "query_result"}}`, with fields named exactly after the SQL's output columns. The save validates the SQL against the analytics policy and the specification against the chart policy before writing anything — a refusal means fix the input, not retry. It does not check column names against the schema, which is why the very next command is always a run: a chart that saves but names a wrong column fails only at run time.

See the numbers before placing it:

```bash
langwatch chart run <chart-id> \
  --start 2026-08-01T00:00:00Z --end 2026-08-08T00:00:00Z \
  --granularity 3600 -f json
```

`--start`/`--end` fill the reserved period parameters and `--granularity` the datapoint step, which only accepts the offered steps: `1` (second), `60` (minute), `3600` (hour). A chart whose SQL declares the reserved period parameters **requires** `--start` and `--end` on every run — there is no default window, and running without them is refused. Only a chart that declares none of them runs without the flags.

Read the run's `diagnostics` before placing it. A `SLOW_QUERY` note means the database spent 5 s or more on the query, or it read a third of a limit: its message says what it read, the likely heavy part of the statement and the fixes. Apply only the fixes that keep the answer the chart asks for (its period and filters stay as they are) with `langwatch chart update`, then run it again; when none does, keep the chart and tell the person it is slow and why.

## Step 4: Place it on an Analytics Report

A saved chart goes on an Analytics Report, never on a Dashboards dashboard (those take widgets: the `dashboard-widgets` skill).

**Which report:** place on the Analytics Report in the user's context (the one they are on, or one they named). If none is in context, ask which one with the `question` tool, one option per report with its id in `ref`. Never pick one from `langwatch analytics-report list` on your own.

```bash
langwatch analytics-report list -f json  # the options for that question
langwatch chart place <chart-id> --dashboard-id <report-id> -f json
```

With no `--grid-row`, the platform allocates the next free row, so it never lands on top of an existing chart. `langwatch chart unplace <chart-id>` takes it off again without deleting it.

## Managing saved charts

```bash
langwatch chart list -f json
langwatch chart get <chart-id> -f json    # SQL, parameters, spec, placement
langwatch chart update <chart-id> --sql-file query.sql --param since=7 --spec-file spec.json
langwatch chart delete <chart-id>   # destructive: confirm on a choices card first
```

`chart update` replaces the whole definition: pass the SQL, every `--param` and the `--spec-file` again, as `chart get` shows them, or the saved parameters and spec are dropped.

## Failure modes worth knowing

- `lwql_not_enabled` — the project's LangWatchQL switch is off; stop and say so.
- A save that succeeds but a run that fails naming a column — the SQL names one that does not exist; re-read the schema (Step 1) and fix the column, then update the chart.
- `saved_workbench_chart_specification_refused` — the Vega-Lite specification breaks the chart policy; simplify it (one `query_result` data source, fields matching the SQL columns).
- `saved_workbench_chart_dashboard_not_found` — the dashboard id is not in this project; list dashboards again.
