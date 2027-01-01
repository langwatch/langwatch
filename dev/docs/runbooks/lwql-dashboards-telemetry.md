# LangWatchQL and Dashboards telemetry

What we record about Dashboards, LangWatchQL and Langy: where each signal
goes, how it gets there, and why we want it. Requirements:
`modules/dashboard/specs/dashboards-telemetry.feature`.

## Where things go, and why there

| Place                                 | What goes there                                    | Why there                                                                                                      |
| ------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **PostHog**                           | things a person did on purpose                     | to see whether people use boards and Langy. PostHog bills per event, so it never gets one event per query run. |
| **Prometheus, shown in Grafana**      | a count, a duration and a row count for every run  | to see volume, speed and errors. A fixed set of series costs the same at any volume.                           |
| **Our own logs (CloudWatch in prod)** | one line per run, with who ran it and how it ended | to find one slow or failing run. Not billed per line; never sent to PostHog.                                   |

A board left open on Live re-runs every widget every minute with nobody
watching. Those runs reach Grafana and the logs only, never PostHog.

## Every signal

### Query runs (server, every run)

| Signal                                                   | Where   | How                                                                                                                      | Why                                                               |
| -------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| `lwql_queries_total{caller,outcome,target}`              | Grafana | `LangWatchQLRunTelemetryService`, after each run ends; `target` is `shared` or `private`, the ClickHouse its route chose | how many runs, from where, on which ClickHouse, and how many fail |
| `lwql_query_duration_seconds{caller}`                    | Grafana | same                                                                                                                     | which callers are slow                                            |
| `lwql_rows_read{caller}`                                 | Grafana | same                                                                                                                     | which callers read the most data                                  |
| `lwql_dashboard_widget_failures_total{template,outcome}` | Grafana | same, for a failed dashboard widget run that was not cancelled                                                           | which stock widget keeps failing, and how                         |
| "LangWatchQL executed" / "failed" log line               | logs    | same; carries `caller`, `outcome`, `queryHash`, board, widget and template ids, and the error code                       | find the run behind a slow or failing number                      |

The Grafana board is `docs/langwatchql-queries-dashboard.json`. Its "Failed
widget queries" tables list failed widget runs by project, newest first.

A "failed" line logs at `warn` when the customer's query is at fault (a memory
or scan limit, a refused statement), at `error` for ours (timeout, database
down, unhandled), at `info` when aborted. It carries `projectId` to group by,
which is the first entry of `projectIds`: the run's own project, or for an
aggregate board or an organisation-wide key the first project of the resolved
scope. A run that resolves no project at all, such as an organisation-wide key
over all projects, carries neither field, so it has no project to group by. Any
other refused run still carries the project it came from, plus any it named.
`projectIds` is a list of the project ids the run covered. Logs Insights shows
each as `projectIds.0`, `projectIds.1`, and so on (the dashboard panel shows the
first three; open the log line for the full list).

A chart, a board header action or a widget's sandboxed frame that crashes while
drawing goes to PostHog as an exception (`surface`, board and widget ids), not
as a product event; so does a chart whose Vega embed or run fails
(`lwql_chart_embed`), and so does a frame whose React, Recharts or Babel did not
load from the CDN (`dashboard_widget_frame_load`, usually the reader's network or
a CDN outage rather than the widget). Each carries the active `trace_id` and
`span_id` when there is one. A frame's compile error or missing export, and a chart's
blocked resource load, are not reported. Tokens, emails and long encoded runs
are masked in the message and stack before they leave the browser. A widget frame
crash reports only its first line, cut to at most 200 characters at a word
boundary, and repeats of the same first line in one mount report once.

### What people do (PostHog)

Sent from the browser through `useUiAnalytics`, after the server accepts the
change. Each event also carries `projectId`.

| Event                                                | Sent when                                                                        | Why                                            |
| ---------------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------- |
| `dashboards.viewed.dashboard`                        | a board opens (`dashboardKind`, `widgetCount`, `dashboardKey`)                   | are boards opened, and which kinds             |
| `dashboards.created.dashboard` / `deleted.dashboard` | the server accepts it (on create: `createdFrom`, `templateId` when from one)     | do people make their own boards, and keep them |
| `dashboards.added.widget`                            | the server accepts it (`addedFrom`, `addedCount`)                                | do people build widgets, and from what         |
| `dashboards.edited.widget` / `deleted.widget`        | the server accepts it                                                            | do people keep their widgets up to date        |
| `dashboards.viewed.widget`                           | half a card first shows on screen, once per card per board view (`widgetSource`) | which widgets are looked at, not only loaded   |
| `dashboards.changed.period`                          | the period changes (`range`, `grain`)                                            | which periods people need                      |
| `dashboards.exported.widget`                         | a CSV download finishes (`format`)                                               | do people take data out                        |
| `dashboards.edited.dashboard`                        | a rename is saved or a drop changes the layout (`change`)                        | do people shape their boards                   |
| `dashboards.favourited.dashboard`                    | a pin is added or removed (`starred`)                                            | which boards people come back to               |
| `dashboards.toggled.langy_traces`                    | a saved widget starts or stops counting Langy's traces (`included`)              | do people want Langy's own traces counted      |
| `lwql.opened.editor`                                 | the widget editor opens (`widgetIs: new or existing`)                            | do people write queries                        |
| `lwql.ran.query`                                     | a member presses Run in the editor                                               | do they get as far as running one              |
| `langy.asked.question`                               | a member sends Langy a question (`surface`: `composer`, `ask_bar`, `add_widget`) | where people ask Langy for help                |
| `langy.applied.proposal` / `discarded.proposal`      | a member applies or discards what Langy proposed (`kind`, or `other`)            | does Langy's help get used                     |
| `insights.filed/seen/archived/kept.insight`          | sent by nurturing from insight's own events, on the person who acted             | are insights read and acted on                 |
| `automations.opened.alert_link`                      | a signed-in member opens a link marked `lw_from=alert` (`landedOn`)              | do alerts bring people back to the app         |

No product event attribute we set carries a raw board or widget id, SQL, a
title or question text; a crash exception names its board and widget by id. `dashboardKey` is 16 hex of SHA-256 of the board id.

## How a run gets its caller

The server sets `caller` from the door the run came in by; the browser cannot
choose it.

- Board widget or Workbench (tRPC): `dashboard_widget` or `workbench`. A From
  LangWatch board's widgets count as `dashboard_widget`.
- Saved chart and source check: `saved_chart` and `source_presence`.
- A daily insights run's look at a board's widgets: `insight_run`.
- An agent judge's query while it judges a trace: `agent_judge`.
- `/api/v1/query`: `langy` for Langy's session key; `cli` and `mcp` from the
  headers the CLI and MCP servers already send; anything else is `rest_api`. A
  copied header only moves a run between `cli`, `mcp` and `rest_api`, so the
  split is for usage, not security.
- `unnamed` when a run names none.

`outcome` is `ok`, `empty` (no rows), `aborted` (the caller hung up, not an
error; excluded from the error rate), `unhandled`, or a handled error code from
a fixed set.

## Alert links

The digest email and the default Slack message mark links into our own app
with `lw_from=alert`. Webhook bodies, custom templates and other sites' links
are sent unchanged. On landing, the app sends `automations.opened.alert_link`
once and removes the marker from the address, so Back, a reload or a copied
link does not send it again.

## What is not recorded, and why

- **The SQL text.** Logs carry `queryHash`: the first 16 hex of an HMAC-SHA256
  of the statement, keyed from the deployment secret (`API_KEY_PEPPER`, else
  `CREDENTIALS_SECRET`, else `NEXTAUTH_SECRET`; the app will not boot without
  one). It groups the same query without revealing it. Replacing it with the
  capped text plus the user id, in our logs only, is waiting on Drew's "go".
- **Runs refused before the app** (a disabled Workbench, the tRPC permission
  check): they never reach the counted layer, so the error rate is a share of
  runs that did.
- **Instant-eval passes**: `executePass` records nothing.
- **Which boards and widgets Langy made**: no "made by" field is stored yet.
- **A question the app passes on**: a question from the ask bar or "Add a
  widget" counts once, where it was asked, not again when the panel sends it.
- **Alert triggers created, changed, fired or delivered**: triggers have no
  change events to count from. Needs its own plan.
- **Report schedules**: their events name no person to count them on. Needs a
  decision.
- **Insight renewals**: a renewal names no person.

## Things to know when reading the numbers

- PostHog events still carry two ids: the page URL the browser host adds to
  every event (a board's URL holds its id) and `projectId`. Removing them would
  change every module's events.
- `dashboards.viewed.widget` also counts a card that is half visible only while
  the board lays out. If it looks high, require 500 ms on screen.
- No sampling. Metrics add a fixed set of series per process (10 callers,
  `unnamed` included, times their outcomes, targets and buckets, plus at most
  one widget-failure series per stock widget and `custom`, times the outcomes).
  Of those, 99 at `query_memory_exceeded` are written at 0 when the process
  starts: 79 widget-failure series (78 stock widgets and `custom`) and 20 run
  series (10 callers on each of the 2 targets). Log and PostHog volume grow with runs and board
  views; measure after the first production week.

## Memory limit hits

A run over the profile's memory cap fails with code 241, counted as
`lwql_queries_total{outcome="query_memory_exceeded"}` and logged as a
"LangWatchQL failed" line at `warn`.

- **The alert (pending).** `sum(increase(lwql_queries_total{outcome="query_memory_exceeded"}[15m])) > 0`,
  a warning with no pending period. It will be a Grafana-managed rule; see
  "Not done yet". Each process writes every caller's `query_memory_exceeded`
  series at 0, on both the `shared` and the `private` target, when its query
  telemetry starts, so the first hit shows as an increase. A first hit landing before the first scrape shows no `increase()`,
  because the scraper never saw the 0.
- **The daily count.** `lwql_dashboard_widget_failures_total{template,outcome}`
  counts every failed dashboard widget run, memory limit or any other code.
  `template` is the stock widget's catalogue id, or `custom` for any other
  widget (a custom one, or an id the catalogue does not know), so the series
  stay at most one per stock widget plus one, times the outcomes. A cancelled
  run (`aborted`) and other callers' failures are not counted here. The daily
  count per stock widget:

  ```promql
  sum by (template, outcome) (increase(lwql_dashboard_widget_failures_total[1d]))
  ```

  Each process writes every stock widget's and `custom`'s
  `query_memory_exceeded` series at 0 when its query telemetry starts, so the
  first memory-limit failure shows as an increase. A first failure landing
  before the first scrape shows no `increase()`, because the scraper never saw
  the 0. Other outcomes have no 0 series, so their first failure in a process
  can be missed. The server's list of
  stock ids is a copy of the catalogue's
  (`modules/analytics/process/src/rules/lwql-stock-widget-ids.generated.json`),
  kept equal by the catalogue's `stock-widget-ids-copy` test. The Grafana panel
  and the daily rule live with the alert rules, in the separate alerting change
  (see "Not done yet").

- **Drilling down to the card.** The metric never names a board or a card; the
  "LangWatchQL failed" line does. CloudWatch Logs Insights, over the day in
  question:

  ```
  fields @timestamp, projectId, dashboardId, widgetId, templateId, outcome, queryHash
  | filter name = "langwatch:analytics:lwql" and msg = "LangWatchQL failed"
  | filter caller = "dashboard_widget" and outcome != "aborted"
  | stats count(*) as failures by templateId, dashboardId, widgetId, outcome
  | sort failures desc
  ```

  The same in LogQL (Grafana, Loki), counted with `count_over_time` over `[1d]`
  if wanted:

  ```logql
  {service_name=~"langwatch.*"}
    |= "LangWatchQL failed"
    | json
    | name = "langwatch:analytics:lwql"
    | caller = "dashboard_widget"
    | outcome != "aborted"
  ```

  Add `templateId = "<the template label>"` to narrow to one stock widget; a
  `custom` count matches lines with no `templateId` or one the catalogue does
  not know.

- **Finding the widget.** `templateId` names the stock widget (empty for a
  custom one) and `widgetId` the card on the board. `queryHash` groups the runs
  of one statement. `projectId` finds the project, and the run's query_log
  entry is the one whose `log_comment` names it.
- **The fallback: 1 GB to 2 GB.** The cap is `maxMemoryUsageBytes` in
  `DEFAULT_LWQL_RESOURCE_LIMITS`
  (`modules/analytics/contract/src/features/lwql/langwatch-ql-limits.ts`),
  turned into the profile's `max_memory_usage` in
  `langwatch-ql-access-model-definition.service.ts`. The restricted identity
  runs up to 10 queries at once (`maxConcurrentQueriesForUser`), so 2 GB each is
  20 GB against 22 GiB per pod. Raising it is the owner's call; fix the query
  first (see analytics ADR-009 for the pattern).

## Not done yet

- The memory alert, and the daily count's Grafana panel and rule: a separate
  alerting pull request, waiting on production reads of the metrics and the
  log fields (tasks#1187). The daily count's metric itself is built.
- The CloudWatch log group and a check of the production numbers after deploy:
  https://github.com/langwatch/tasks/issues/1040.
