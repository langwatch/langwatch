# ADR-010: A read of a whole-history view needs a lower bound its scan can use, and a limit refusal says which views it read

**Date:** 2026-12-11

**Status:** Accepted. Behind `release_lwql_require_time_bound`, off by default. Numbered after
#10407's ADR-009; renumber if that lands under another number.

## Context

A LangWatchQL read of `traces`, `trace_metrics`, `evaluations`, `simulations`, the other
latest-in-order views (ADR-006) or `coding_session_events` (whose agent-name join reads every
declaration, ADR-005) works through the project's whole history before the caller's filter
applies, unless a lower bound on the view's time column reaches the scan through a floored twin.
A statement with no such bound runs, and on a large tenant ends in "This search was too large"
(`query_memory_exceeded`) with fixed tips that name neither the view nor the cause.

## Decision

1. **One window rule.** `timeWindowReads` labels every catalogued view read: `none` (no condition
   on its time column), `not-usable` (a condition the scan cannot use: a function of the column,
   an upper bound only, a bound under `OR` or only in `HAVING`, a SELECT or `WITH` alias of the
   column's name), `reaches-scan`, `after-dedup`, or `no-effect` on a PostgreSQL-resident view,
   whose read no condition of the caller's shortens. A bound counts only in the SELECT that reads
   the view and on the read's own column (qualified, `database.view.` included, or bare in a
   one-table block). Four readers use it and nothing else: the required window, the
   `UNBOUNDED_TIME_RANGE` note, limit refusals and the `SLOW_QUERY` note. All four judge
   "unbounded" (`none` or `not-usable`) through the one predicate, `isUnboundedWindow`.
2. **Required window (reader 1).** With `release_lwql_require_time_bound` on for every project
   a run reads, a read of a view `requiresTimeWindow` names (ClickHouse-resident, a time column,
   latest-in-order dedup or a derived join) whose window is `none` or `not-usable` is refused
   before anything runs: HTTP 400 `lwql_not_permitted` with one `TIME_RANGE_REQUIRED` violation
   per read, naming the view, the column (when the caller may see it) and two copy-paste
   rewrites. The flag is asked only when a read would be refused. Lookup failure or a second's
   silence reads as off, with one warning.
3. **Key equality.** An equality of `coding_session_events.SessionId` with a constant counts as
   a bound: the predicate reaches the scan through the join key (measured, 7,225 of 120,209
   rows). `traces.TraceId = '<literal>'` does not: `LIMIT 1 BY` keeps it off the scan (60,106
   rows, the whole history), so it is refused and the hint points at a time bound.
4. **Opt-out.** A service's own fixed statement that needs no period (the Flight Deck's "any row
   ever" presence check) passes `timeBoundExemption: { reason }` on the run input. No transport
   schema carries it; zod drops it from a request body.
5. **Diagnostics (reader 2).** `UNBOUNDED_TIME_RANGE` now covers `not-usable` too, and its
   message says which case. No new success code: the generated Python SDK parses codes into a
   closed enum.
6. **Refusals (reader 3).** A `query_memory_exceeded`, `query_scan_limit_exceeded` or
   `query_timeout` refusal is rebuilt with `meta.reads` (view, time column, window, wide columns
   the statement referenced) and a hint for the likeliest read leading its tips. Code, status
   and `retryable` are unchanged. Only catalog names go in: no statement, literal, project or
   twin name. The failure log line adds `code` and each read's view, window and wide columns.
   The hint fits the database that stopped the run: a PostgreSQL read's when PostgreSQL cancelled
   it or holds every read, with `meta.ignoresTimeRange` set and no other tip, except that a
   memory refusal keeps the registry's, as a filter can lower ClickHouse's memory; else a
   ClickHouse read's. The executor names PostgreSQL on the error, as the reads alone cannot tell.
7. **Server-wide memory.** ClickHouse raises 241 `MEMORY_LIMIT_EXCEEDED` for a query's own cap
   and the server's total alike, and `@clickhouse/client` 1.23.0 exposes only `code` and `type`.
   Telling them apart would mean reading the message text, which echoes the caller's SQL, so
   every 241 keeps the per-query refusal. There is no "server busy" tip.
8. **Completeness.** A run's completeness read follows the run's keyed floor, so the report
   counts the rows the run read; with the flag off both read the view as written.
9. **The rewrite decides `reaches-scan` (amendment 2026-12-11).** On a view that dedups or joins
   over its whole history, a bound reaches the scan only on a read the floor rewrite sends to its
   twin. The rewrite's own per-SELECT answer, `floorSitesOf`, is recorded on each walked block
   and read by the window rule, so the two cannot disagree. A bound the rewrite does not carry
   (in `PREWHERE`, on the non-leftmost side of a `LEFT JOIN`, on a name a `WITH` also spells, on
   a qualifier a SELECT alias shares, or in a statement naming `database.view.column`) reports
   `after-dedup`. It still counts as a bound for the required window. Chosen over teaching the
   rewrite `PREWHERE`: that closes one of the five cases, and the agreement test now covers all.

## Consequences

- It is a cost guard, not access control: a hidden view still answers `TABLE_NOT_ALLOWED`
  first, unchanged, and `OccurredAt >= '1970-01-01'` passes (a maximum window is a separate
  decision).
- Saving is refused too (amendment 2026-12-11). A new operation,
  `AnalyticsApi.assertLangWatchQLTimeBoundOnSave`, refuses a dashboard widget's query or a saved
  chart whose run would earn `TIME_RANGE_REQUIRED`, with the same violations, while the flag is on
  for every project that run reads (a widget query's `projects`, else the saving project), the
  run's own rule. `validateLangWatchQL` stays synchronous. Any other refusal is left to
  the run, so with the flag off a save is unchanged. A widget is judged under the project's own
  protections (its save carries no member's), a saved chart under its author's. The board editor
  shows the refusal inline and keeps the editor open.
- Flags are looked up for the project inside its organisation, so an organisation-wide rollout
  of either flag reaches its projects.
- Shipped statements were bounded where they read a required view with none: three stock
  widgets (`ship-verdict/costs`, `ship-rollout/traffic`, `ship-rollout/checks`) and the
  coding-agent-cost skill's newest-event statement.
- Rollback: turn the flag off per project.

## Amendment 2026-12-15: an after-dedup bound needs a window too

Reason: a bound the floor rewrite does not carry reads the whole history before it filters, so
counting it as a window let the costliest reads through.

- **Decision 2.** The rule covers every view with a floored twin (`hasHistoryFloor`), not only
  latest-in-order dedup and derived joins: `spans`, the rollups and the derived views included.
- **Decision 9.** An `after-dedup` bound (in `PREWHERE`, on the right side of a `LEFT JOIN`, as
  `database.view.column`, on a qualifier a SELECT alias shares, or on a name a `WITH` also
  spells) no longer counts for the required window: the read is refused with
  `TIME_RANGE_REQUIRED`, as an unbounded one is.
- `release_lwql_require_time_bound` stays off; with it off these reads run as before and earn the
  note.
