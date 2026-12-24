# ADR-006: The views the stock widgets read keep each row's latest version without FINAL, over columns the projections write

**Date:** 2026-11-11

**Status:** Accepted. The owner ruled out `FINAL` on the views the stock widgets read
(2026-11-12), so decision 1 keeps `LIMIT 1 BY` on the eight views pinned to `latest-in-order`.
It goes against `.claude/rules/database.md`, which asks for IN-tuple dedup (`GROUP BY key` +
`max(UpdatedAt)`) rather than `LIMIT 1 BY` on tables with heavy columns, because `LIMIT 1 BY`
materialises whole granules. Here the subquery reads only the view's columns, in sort-key order.
Its measured cost: the four example queries peak at 1.4 to 3.4 times before's memory (below).
The IN-tuple form was not measured for these views.

## Context

ADR-004 moved the stock widget queries off the attribute maps. Two costs were left. Every
LangWatchQL view still read its table with `FINAL`, which merges every column a query reads across
every part of the range. And the typed columns came from MATERIALIZED expressions: a background
mutation per table had to rewrite old parts (all of `stored_spans` for the five span columns), and
an expression on a table is not the event-sourced fold the owner's rule asks for. The rule: widget
data comes from fold or map projections, the views the stock widgets read use no `FINAL`, and no
new MATERIALIZED column.

## Decision

1. **Latest-in-order dedup.** A view may pin `dedup.strategy: "latest-in-order"`. It reads its
   table through a subquery
   `ORDER BY <full sort key, stableColumns>, <version> DESC, <tieBreakColumns> DESC LIMIT 1 BY <full sort key, stableColumns>`:
   whole rows, newest version first, one per key. The order matches the table's, so `optimize_read_in_order` merges the parts
   as a stream with no hash state. A caller's filter on a key column does not reach the primary
   key or the partitions through `LIMIT 1 BY`; only a floored twin's bound, read inside the
   subquery, prunes (amended 2026-11-16), or a trace-ids twin's cut for a pass (amended 2026-11-24). An earlier form, `GROUP BY` the key with `argMax` per column under
   `optimize_aggregation_in_order`, measured far worse (below) and was replaced; the profile pins
   no `optimize_aggregation_in_order`, so it stays the server default. Eight views pin the strategy:
   `trace_metrics`, `traces`, `evaluations`, `simulations`, `experiment_run_results`, `experiment_items`,
   `simulation_trace_metrics` and `gateway_request_spend`. `span_metrics` takes none (decision 5).
   Every other view keeps the shipped `FINAL`.
2. **Version ties.** Where a replay can rewrite a row with the same `UpdatedAt`, the view breaks
   the tie by `Version` (`trace_metrics`, `traces`, `evaluations`, `simulations`,
   `experiment_run_results`, `gateway_request_spend`), as `FINAL` does by keeping the later insert.
3. **Trace columns from the fold.** The `trace_analytics` fold writes the three ADR-004 columns
   (goose 00128 adds them as plain `String DEFAULT ''`) from the trimmed attribute map it stores.
   `metadata.environment` falls back to `metadata.env`. The projection version is bumped. The
   nine goose 00126 columns are computed by the database from `Attributes` (amended 2026-11-13).
4. **The MATERIALIZED handover (expand/contract).** The nine 00126 columns stay MATERIALIZED, so
   every writer, old or new, gets them. The contract step is
   `MODIFY COLUMN ... REMOVE MATERIALIZED`: metadata only, and safe only once every part holds the
   values (the 00126 step stored them) and every writer writes them. It must not run until the
   fold writes the nine again (amended 2026-11-13). New column names instead would leave rows
   older than the replay without values and nine duplicate columns.
5. **Span columns from a map projection.** A new map projection, `spanAnalytics`, beside
   `spanStorage`, writes `span_analytics` (ReplacingMergeTree(ProjectedAt), partitioned by
   `toYearWeek(StartTime)`, ordered by `(TenantId, TraceId, SpanId)`, no maps), and the
   `span_metrics` view exposes it, all but `InputHash`: the analytics views expose no captured
   content, not even a hash of it (#6856). `ErrorType` falls back from `exception.type` to
   `error.type`; `InputHash` is the first 8 bytes of the input's SHA-256, and 0 for a span with no
   input. The stock span widgets read `span_metrics`. Their presence checks still read `spans`,
   since they look back 90 days, and so do the loop widgets, which compare `CapturedInput`.
   `span_metrics` reads `span_analytics` with no dedup (`strategy: "none"`): the map projection
   writes each span once and keeps a span's first copy. Duplicates are rare (the ADR-034
   amendment residuals), and a read counts them. Under the production pin (compatibility 25.10,
   which turns `optimize_limit_by_in_order` off) a `LIMIT 1 BY` here held every span key of the
   period and ran 11 stock widgets out of memory in under 3 seconds.
6. **History by replay, not by mutation.** The `spanAnalytics` replay fills spans that are
   missing; it goes through first-write-wins, so it cannot correct a stored span. Two
   `defineProjectionReplayStep` steps, one per lane (`traceAnalytics`, `spanAnalytics`), replay
   the last 62 days (the longest stock period plus two) after old writers are gone. No goose
   file starts a mutation; the 00128 fill steps are gone.
7. **The span floor.** The replay step's report keeps the instant its lane was first replayed
   from (`replayedSince`). The trace module reads it from the upgrade ledger
   (`TraceApi.getSpanAnalyticsFloor`); analytics serves it (`analytics.lwql.spanDataFloor`). A
   widget that reads `span_metrics` over a period starting before the floor shows "Span data from
   <date>". While the step runs, the floor is the instant it started. Before it starts (no
   ledger row yet, or one not started) every span widget shows "Span history is still being
   rebuilt", whatever its period, rather than undercount silently. A fresh install records the
   step as not needed and shows nothing.

## Consequences

- **Version ties without a tie-break.** On an exact tie of the version column with no tie-break
  (`experiment_items`, `simulation_trace_metrics` on `OccurredAt`), `LIMIT 1 BY` keeps whichever row the sort meets first and `FINAL` the last
  inserted. The two differ only if one event was folded twice in the same millisecond with
  different values.
- **A span written twice.** `span_metrics` counts a second copy of a span until a merge removes it:
  an insert retried after it landed, or the replay of decision 6 reaching a span the live writer
  already wrote. A span re-sent with a different start time is two rows, where `FINAL` on
  `stored_spans` keeps one.
- **Time pruning.** `span_metrics`, which takes no dedup, prunes by time through the caller's
  filter. On the eight `latest-in-order` views a time filter applies after the dedup: their cost
  grows with the project's history, not the period. `trace_metrics` prunes only through its
  floored twin's bound (amended 2026-11-16). Measured below (for the argMax form).
- **Rollout and rollback.** A row an old writer writes during the rollout, or after a rollback,
  holds '' in the three 00128 columns and has no `span_analytics` row until a replay reaches it.
  `span_metrics` is empty before its replay runs, and holds nothing older than the floor.
- **`InputHash`** is computed in the projection, not by ClickHouse, and no view exposes it.

## Measurements

All on ClickHouse 26.8.36.3, restricted profile (1 GB, 10 s, no spill), 2M traces and about
40M spans a month over 60 days (4.4M `trace_analytics`, 85M `span_analytics` rows), one shared
host with a load average of 25. Failures are out of all 210 stock queries and out of the 145 that
read one of the nine views. The other 65 read no pinned view; they fail 0 (30 days) and 2 (60
days, two `evaluation_metrics` coverage queries that also fail on main) in every configuration.

| Configuration (CH 26.8.36.3)             | 30 days: all / affected | 60 days: all / affected |
| ---------------------------------------- | ----------------------- | ----------------------- |
| Before: main's SQL, FINAL views          | 39/210, 39/145          | 47/210, 45/145          |
| New SQL, `argMax` + aggregation in order | 76/210, 76/145          | 104/210, 102/145        |
| New SQL, `LIMIT 1 BY` (shipped)          | 42/210, 42/145          | 60/210, 58/145          |
| New SQL, nine views on FINAL             | 38/210, 38/145          | 55/210, 53/145          |

- **Against before.** `argMax`: 37 newly fail at 30 days and 57 at 60, none fixed. `LIMIT 1 BY`:
  11 newly fail and 8 pass that failed (30 days); 14 and 1 (60 days). New SQL on FINAL: 9 and 10;
  13 and 5. A first run of before and `argMax` on the same data gave 34/75 (30 days) and 45/103
  (60 days), so run-to-run noise on this host is several queries; the `argMax` gap is not noise,
  the gap between `LIMIT 1 BY` and new SQL on FINAL is near it.
- **New SQL on FINAL, the 18 labels that differ from before at 60 days**, rerun three times each
  without `optimize_aggregation_in_order`. 6 pass all three runs on both; 4 time out on main in
  1 or 2 of 3 runs only (noise); 3 fail every main run and pass on the new SQL, which dropped
  their `traces` read (999 vs 788 MB); one fails on both (`ext-field-accuracy/wrong`, 997 MB). One is a proof-data artefact: `up-step-latency/operations`
  reads `span_metrics` (85M rows over 60 days) where main read `spans` (42M rows, 30 days
  seeded); FINAL on either table reads every part, since `StartTime` is not in the sort key.
  (For `spans`, a read bounded below on `StartTime` now merges only the versions from the bound:
  ADR-005, amendment 2026-12-14.)
  Three were real regressions in the ADR-004 rewrite (`att-change/change`,
  `ck-trend/changes`, `ext-cost-per-doc/changes`, 0 of 3, out of memory): their anti-join held
  3.5M trace id strings. They now hold `cityHash64` of the id and pass 5 of 5 at 595 to 780 MB
  (main 635 to 745 MB). Two of them take about 7.5 s against main's 4 to 5 s.
- **Example peaks, 30 / 60 days, MB** (before, `argMax`, `LIMIT 1 BY`, FINAL + new SQL):
  `traffic/main` 91/157, 586/952, 163/293, 87/159. `error-rate/main` 48/85, 656/out of memory,
  149/286, 47/95. `scenarios/trend` 29/30, 453/457, 40/44, 30/33. `fd-gateway/main` 66/62,
  639/624, 134/131, 66/72. `LIMIT 1 BY` costs about twice FINAL: it carries every column the view
  exposes through the ordered merge, where FINAL carries only the columns the query reads.
  (Corrected 2026-12-11: the subquery's unused columns are pruned. `LIMIT 1 BY` reads only the
  columns the query reads, plus the key and version, but over every version of the tenant's
  history. See the 2026-12-11 amendment, step 0 (a).)
- **Why `argMax` was worse.** The in-order plan runs one aggregation stream per part read (16 on
  30 days of `trace_analytics`, 36 on `trace_summaries`), each buffering up to
  `aggregation_in_order_max_block_bytes` (50 MB). At 1 MB `traffic/main` still took 217 MB; hash
  aggregation took 461 MB.
- **Pruning.** `traffic/main` on `trace_metrics` reads 2.2M rows for 30 days and 4.4M for 60
  under `LIMIT 1 BY`. For the `argMax` form, `traces`, `evaluations`, `simulations` and
  `gateway_request_spend` read every part; with 10 months of history and no cap those widgets
  needed 1.0 to 3.5 GB and 15 to 73 s. Not yet measured for `LIMIT 1 BY`; the same cause applies.
- **A global `optimize_aggregation_in_order = 1`**, which only the `argMax` form needed, was
  measured and is not pinned. It leaves most
  `spans` queries unchanged; a `GROUP BY TraceId` over 30 days of `spans` drops from 450 to 291 MB
  but takes 5 to 7 s instead of 3; `spans` joined to `trace_metrics` uses 34% more memory (322 to
  432 MB); a raw `evaluation_metrics` query without the floor rewrite goes from 943 MB to out of
  memory (unchanged as the executor sends it, floor-rewritten). The `LIMIT 1 BY` row above ran
  with it on; `LIMIT 1 BY` does not aggregate, so it does not depend on it.
- **Row equality.** On seeded versions, duplicates, a replay tie and a moved anchor, with merges
  stopped, each of the nine views returns exactly its FINAL twin's rows (EXCEPT empty both ways),
  for both the `argMax` and the `LIMIT 1 BY` forms.

## Amendment 2026-11-13: the fold does not write the nine MATERIALIZED columns

The fold first wrote the nine 00126 columns with `insert_allow_materialized_columns = 1` and a
named column list. In production that insert failed with `ILLEGAL_COLUMN` despite the setting;
the cause is not yet known (async inserts are a candidate). The fold now writes only the three
plain columns, and the database computes the nine from `Attributes` with the 00126 expressions.
The contract step (`REMOVE MATERIALIZED`) must not run until the fold writes the nine again and
that write is proven against ClickHouse with production settings: run now, it would leave the
nine empty on new rows.

## Amendment: retraction-pair projections settle instead (ADR-007)

The stock evaluation widgets read `trace_evaluation_metrics` and `trace_evaluation_checks`, over
`trace_evaluation_analytics`, a `VersionedCollapsingMergeTree` the trace fold writes with a
retraction for every change. Those views take neither `FINAL` nor `LIMIT 1 BY` but the `settled`
strategy: `GROUP BY` every column read, `HAVING sum(Sign) > 0` (ADR-007).

## Amendment 2026-11-16: a floored twin for trace_metrics, none for evaluations

`LIMIT 1 BY` stops the caller's `WHERE` from reaching the table: a local `EXPLAIN indexes = 1`
of the changes and capability-gap stock queries shows `MinMax Condition: true` on every
`trace_summaries` and `trace_analytics` read, so each widget reads the tenant's whole history
(87 production queries hit the 1 GB cap in seven days). ADR-005's floored twin now covers
`latest-in-order`: the twin's subquery reads `WHERE <floor column> >= {lwql_floor}` before its
`ORDER BY ... LIMIT 1 BY`, and the executor's rewrite is unchanged. The bound may also call
`least` and `greatest`, which the sources lookup bound uses (ADR-003). `trace_summaries` reads keep
`MinMax Condition: true`: `traces` takes no floor (below).

A twin returns exactly the view's rows at or after the bound when no newer version of a row has
an earlier floor column than an older one (ADR-005, decision 2). Per view:

- **`trace_metrics`, `OccurredAt`: exact by construction.** `OccurredAt` is in the `LIMIT 1 BY`
  key, so the floor keeps or drops a key's versions together. A trace whose anchor moved keeps its
  two rows in both.
- **`traces`, `OccurredAt`: unsafe, not floored.** `trace_summaries.OccurredAt` is the ADR-087
  storage anchor, frozen once `storageAnchorMs > 0`. But the trace-summary projection sets
  `trustAbsentMiss: true` and starts each fold from `storageAnchorMs: 0`, so a fold that misses the
  stored row (outside the ±7-day read window) starts fresh and `anchorStorageTime` freezes the
  `OccurredAt` of the span it meets first, which can be earlier than the stored anchor. That newer
  version sits before the floor while the older one sits after it: the twin would drop the newer
  version and return the stale row, where the view returns none. `traces` keeps reading its whole
  history until the anchor cannot fall. (Superseded 2026-12-11: `traces` takes a keyed floor, which
  is exact without a monotone column. See that amendment.)
- **`evaluations`, `ScheduledAt`: not monotone, not floored.** The row writes
  `scheduledAt ?? createdAt` (`evaluation-run-write.repository.ts`), and only the scheduled event
  sets `scheduledAt`. No producer of that event was found after #2248 replaced the two-step
  evaluation events with one `reportEvaluation`, so `ScheduledAt` is likely the wall clock of the
  fold that first built the run's state. No cache sits in front of the run store
  (`evaluation-processing-stores.pipeline.ts`), so a fold whose read misses or returns a stale
  version can write a later version with an earlier `ScheduledAt` than the one before it. The twin
  would then return that stale earlier version where the view returns no row. `evaluations` keeps
  reading its whole history; its stock reads bounded on `ScheduledAt` are sent as written.
  (Superseded 2026-12-11: `evaluations` and `simulations` take a keyed floor. See that amendment.)

Not floored (superseded 2026-12-11 for `simulations` and `coding_sessions`, which take a keyed
floor): `simulations` (its row is stamped `StartedAt ?? CreatedAt`, the fold's clock, until
the started event brings an earlier time; a snapshot before the started event does the same) and
`coding_sessions` (`StartedAt` is the minimum of the session's signals, ADR-071). `spans` keeps
`FINAL`, through which the caller's bound already reaches the read (`MinMax` on `StartTime`).
`lwql-dedup-floor.rules.unit.test.ts` lists every deduplicated view without a floor and the reason,
so a new one cannot ship reading its whole history unremarked.

## Amendment 2026-11-24: a trace-ids twin for the Instant Evals passes

The key and sample passes picked a page of trace ids first, then read the thread id (a lookup
into `Attributes`) only for those traces (#9858). Through `traces` that bounded nothing: no filter
reaches below `LIMIT 1 BY`, so `TraceId IN (page)` still read every trace's attribute map across
every part (1.5 GB at the test seed of 198,000 traces in about 108 parts, against a 100 MB cap).
`EXPLAIN PIPELINE` puts the filter after `LimitByTransform`. Settings do not help: smaller blocks,
`read_in_order_use_buffering = 0`, smaller read buffers, `optimize_read_in_order = 0` with external
sort all still hit the cap. A parameterised view's argument must be a literal or a query
parameter (a scalar subquery, a `WITH` alias or `arrayMap` is refused, Code 456), so the page's
ids cannot be handed to a twin within one query.

1. **The twin.** Every `latest-in-order` view whose dedup keys include `TraceId` (`traces`,
   `trace_metrics`, `simulation_trace_metrics`) gets `<view>__ids`: the view with
   `WHERE TraceId IN ({lwql_trace_ids:Array(String)})` inside the subquery, before `ORDER BY` and
   `LIMIT 1 BY`, where a floored twin puts its floor. `TraceId` is a `LIMIT 1 BY` key, so the cut
   keeps or drops a key's versions together and the twin returns exactly the view's rows of those
   traces. Provisioned, granted and rebuilt beside the view, like a floored twin.
2. **The passes.** A key or sample pass that projects more than the row ids sends two queries:
   the page's row ids over the statement as written, then the page's keys under the same
   condition, order and limit, restricted to those traces and read through the twin. Exact: a
   further row of those traces that meets the condition sorts after the page's last row. A page
   (hydration) pass reads the twin cut by its own trace ids. `LangWatchQLPassRunService` holds
   this; `executePass` and the memory test both run passes through it.
3. **Only where the cut cannot change a row.** The statement is sent to the twin only when it is
   one SELECT over one twin-able view with no join, array join, grouping, window, aggregate,
   `LIMIT`, `LIMIT BY`, `DISTINCT`, column set or transformer (`COLUMNS`, `REPLACE`, `APPLY`,
   `EXCEPT`, a qualified star), no reference that would resolve past the twin's alias (the view's
   name beside an alias, or `db.view.column`), its result's `TraceId` is the view's own, and it
   does not declare the key step's own parameter. Anything else is read as before, unbounded. A
   twin refused as missing or not granted is read as written, only when the refusal names it.
4. **The page stays exact.** Each step evaluates `now()` on its own, so a moving window can drop
   a picked row before step two. When step two returns other row ids than step one picked, both
   steps are read again (twice at most), then the page is read as one query. The pass reports the
   rows and bytes every query read.

Measured on the test seed (ClickHouse 25.8, 100 MB cap, `max_threads = 4`), peak per query: the
sample pass 70 MiB (row ids) and 21 MiB (keys over the twin, 45,900 rows read); a later key page
73 MiB and 26 MiB. Before, both passes failed at the cap; uncapped they peaked at 1.5 GB.

**Trade-offs.** One more parameterised view per twin-able view to provision, grant and keep in
step with its view, read only by passes. A two-step pass costs a second round trip. The row-ids
step still reads `TraceId` for the tenant's whole history through `LIMIT 1 BY` (70 to 75 MiB
here), so it still grows with history, though no longer with the attribute maps. `FINAL` stays
ruled out (decision 1).

## Amendment 2026-12-11: a keyed floored twin for traces

One `Attributes` key on `traces` over one day peaked at 382 MiB on the long-history test seed
(8.9 MiB with `FINAL`), and a 30-day read of it is refused at the 1 GB cap on a history four times
that seed (langwatch/langwatch#10227). The stable floor of the 2026-11-16 amendment cannot apply:
a newer version can carry an earlier `OccurredAt`.

**Step 0, measured before the code** (local harness, seed of the memory suite, 30,000 history rows
of two versions over 182 days, 2 KiB payloads):

- (a) Unused view columns are pruned inside the `LIMIT 1 BY` subquery. A one-day scalar read
  (`TraceId, TotalDurationMs`) read 4.9 MiB and peaked at 11.3 MiB; one `Attributes` key read
  130.3 MiB and peaked at 377.5 MiB. `system.query_log.columns` names only the columns read, the
  key and the version. The cost is the whole history of the columns the query reads.
- (b) The hashed condition below lands in `Prewhere` by itself (`EXPLAIN actions = 1`), so it
  needs no `PREWHERE` slot of its own.
- (c) A 30-day read of one `Attributes` key: the view 378.2 MiB peak and 130.3 MiB read, the
  hand-written keyed twin 83.3 MiB and 26.3 MiB, the same rows.
- (d) `TraceId = '<literal>'` does not narrow `traces`: it reads all 60,106 rows, as the
  whole-history read does. It is no bound for this view. `SessionId = '<literal>'` does narrow
  `coding_session_events` (7,225 rows read against 120,209).

**Decision.**

1. **A keyed floor.** `dedup.floorKind: "keyed"` (beside `floorColumn`; `stable`, the default,
   is the floor of ADR-005) makes the twin keep, inside the subquery and before `ORDER BY ...
LIMIT 1 BY`, every version of each key that has any version at or after the bound:
   `sipHash128(TenantId, TraceId) IN (SELECT sipHash128(TenantId, TraceId) FROM trace_summaries
WHERE OccurredAt >= {lwql_floor})`, ADR-005's 16-byte hash on the `LIMIT 1 BY` keys. Only
   `latest-in-order` and `in-tuple` (see `coding_sessions` below) render it; under any other
   strategy no twin is provisioned, so a bounded read is sent to the view as written.
2. **Exact without a monotone column.** A key whose latest version is at or after the bound is in
   the set, so all its versions are read and the same latest version wins. A key outside the set
   has no version at or after the bound, so the caller's own filter drops it anyway. A hash
   collision only adds a key, which the same argument makes harmless. This holds when the
   caller's bound is on the same exposed column with no transform (the rewrite requires it), each
   view read gets its own floor (the rewrite floors each reference), and the set is cut on the
   `LIMIT 1 BY` keys or a coarser list.
3. **The tenant leads the hash.** The set is read as the invoker, under the same row policy as
   the rows, and the tenant column is the hash's first input, so one tenant's key never admits
   another's version. Provisioning refuses a keyed floor whose tenant column is not a dedup key.
4. **Behind per-project release flags.** Each keyed view names the flag that opens it
   (`dedup.floorFlag`, `release_lwql_keyed_floor` when absent): `traces` is on
   `release_lwql_keyed_floor`; `evaluations`, `simulations` and `coding_sessions` are on
   `release_lwql_keyed_floor_more_views`. The rewrite sends a bounded read of a keyed view to its
   twin only when that view's flag is on for every project the run reads; a run asks only the
   flags of the keyed views its statement names. A lookup that throws, or answers after one
   second, reads as off and logs one warning. Off, every read of those views is sent as written,
   as before. The twin is provisioned and granted either way, so switching a flag needs no deploy.
5. **The twins' parameters are reserved.** A request that supplies `lwql_floor` or
   `lwql_trace_ids` in `parameters`, declares either, or assigns either by alias, `WITH` or `SET`
   is refused as `lwql_reserved_parameter_supplied` (HTTP 400) before anything runs, so no read
   depends on how the server resolves a view argument against a query parameter of the same name.

**Measured** (`lwql-latest-in-order-memory`, `lwql-keyed-floor-scale`, shipped limits,
`max_threads = 4`, median of three):

| Read                                   | As written                 | Keyed floor               |
| -------------------------------------- | -------------------------- | ------------------------- |
| 1 day, `TraceId, TotalDurationMs`      | 12.1 MiB, 4.9 MiB read     | 6.1 MiB, 3.6 MiB read     |
| 1 day, one `Attributes` key            | 382.3 MiB, 130.3 MiB read  | 7.5 MiB, 6.3 MiB read     |
| same, history twice as long            | not measured               | 8.1 MiB, 10.1 MiB read    |
| 30 days, one key, 120,000 history rows | refused (241) at 947.6 MiB | 264.8 MiB, 104.8 MiB read |

Doubling the history grew the attribute read's bytes by 3.96 MB, against 3.77 MB the added
history's `TenantId`, `TraceId` and `OccurredAt` hold. The 30-day keyed read returns the view's
18,512 rows (`EXCEPT ALL` empty both ways).

`FINAL` is no reference for these rows. Over keys whose anchor moved, `lwql-keyed-floor` counts
the view's rows per window: the twin matches the view for every floor and for both `>=` and `>`,
while `FINAL` returned 6 rows where the view returned 4: partition pruning drops the partition
that holds a newer version an anchor moved back.

**Trade-offs.** The key check reads `TenantId` and `TraceId` over the tenant's whole history, so a
scalar read saves about a quarter of its bytes, not more; its peak halves. The key set cannot
spill (ADR-005); a month of a busy tenant's traces is about 32 MB of hashes. An insert landing
between the set and the read can leave a brand-new key out of one read: milliseconds, no worse
than ingestion lag. The trace id index (`trace_summaries_id_index`, migration 00110) would give an
exact partition floor, but needs a grant on the index, a readiness check, and a `GROUP BY` or
`FINAL` over the tenant's index; not taken. An unhashed `(TenantId, TraceId) IN (...)` set prunes
no more (trace ids are random, so a window's keys touch nearly every granule) and costs more
memory; not taken. The other unfloored views keep reading as written until a measured failure
puts them on a keyed floor.

**`evaluations` and `simulations`** take the same keyed floor, behind
`release_lwql_keyed_floor_more_views`:
`evaluations` on `ScheduledAt`, keyed by `(TenantId, EvaluationId)`, and `simulations` on
`StartedAt`, keyed by `(TenantId, ScenarioRunId)`. A newer version of either can carry an earlier
time (the 2026-11-16 amendment), which a keyed floor keeps exact. `lwql-keyed-floor-runs` checks
both twins against their views for every window, `>=` and `>`, and with that flag off.

**`coding_sessions`** takes a keyed floor on `StartedAt`, behind
`release_lwql_keyed_floor_more_views`. `StartedAt` is the
minimum of the session's signals (ADR-071), so a newer version can carry an earlier one, and the
in-tuple dedup groups by `(TenantId, SessionId)`, not `StartedAt`, so a plain floor would return
an older version the view never does. `in-tuple` now renders a keyed floor too: the
`GROUP BY ... max(UpdatedAt)` subquery reads only the sessions in the hashed key set, and the
outer match on `(keys, latest version)` drops the rest. Its limit: this shrinks the dedup set,
not the outer scan, which still reads every row of the tenant's history and checks it against the
set; the latest-in-order twins, by contrast, cut the rows before `LIMIT 1 BY`.

`evaluations`, `simulations` and `coding_sessions` were added after an audit of the view
catalogue, not after a measured failure, so they sit on their own flag,
`release_lwql_keyed_floor_more_views`, off by default and kept off until a memory measurement
like the one for `traces`; `traces` stays alone on `release_lwql_keyed_floor`.
`lwql-keyed-floor-runs` logs each twin's rows read and peak memory beside its view's: the key set
prunes no part of the outer read, so the saving to look for is memory, not rows read.

## Amendment 2026-12-14: the traces keyed floor has no switch

2026-12-14: the owner asked for no switch; `release_lwql_keyed_floor` is deleted and traces' keyed
floor is always on; `release_lwql_keyed_floor_more_views` still gates the other keyed views.
Decision 4 of the 2026-12-11 amendment now holds only for views that declare `dedup.floorFlag`: a
keyed view without one is floorable on every run, so a run that names only `traces` asks no flag,
and a missing lookup, a flag off or a lookup that fails still sends a bounded `traces` read to
`traces__floor`. A deployment whose twin is not readable yet still answers as written.

## Amendment 2026-12-15: keyed by default, and the keyed twin by set

Reason: the derived views read their whole history on every bounded read, and the review of the
keyed floors found the 2026-12-11 shape and its measurements no longer match what ships.

1. **Keyed is the default floor for derived views, with no flag.** A derived view that is not a
   rollup gets `floorKind: "keyed"` and the rows-read debt unless its override says `stable` or
   states its own exemption. `traces` is keyed with no flag (amendment 2026-12-14).
   `evaluations`, `simulations` and `coding_sessions` stay behind
   `release_lwql_keyed_floor_more_views` until a follow-up removes it.
2. **Keyed is exact whatever the writer does; stable only where it provably never moves.** An
   override says `stable` only beside the writer code that shows the floor column is written once
   per key or never falls between versions.
3. **Tenant-qualified grain.** A keyed floor hashes the tenant first: a derived view's grain
   leaves the tenant out, since the row policy scopes it, but the hash set must not let one
   tenant's key admit another's.
4. **The keyed latest-in-order twin is a two-stage set.** The inner query groups the hashed keys'
   rows by the keys and keeps `max(version)` and `argMax(tie, (version, ties...))`. The outer
   query reads the view's columns `WHERE (keys..., version, ties...) IN (inner)`, then
   `LIMIT 1 BY keys`, with no `ORDER BY` and no `SETTINGS` (the restricted profile is
   `readonly = 1`). The tuple leads with the keys, which are the table's full sort key, so the
   set prunes granules. It is exact: the set holds each kept key's newest (version, ties) tuple,
   which is the row the plain view keeps. On a full tie it returns one whole row, as the plain
   view does. This supersedes decision 1's "before `ORDER BY ... LIMIT 1 BY`" shape. A one-pass
   `argMax(tuple)` form was measured worse: 447 to 532 MiB against 168 to 196 MiB plain.
5. **Debts and waivers (#10583).** `coding_tool_results`' exact body join owes rows read and
   memory. `coding_session_events` waives memory: its declarations copy is unpartitioned and
   ordered by hashed session, so its join reads the copy whole. `governance_cost_restatements`
   owes rows read: ordered by restatement key and unpartitioned, its `Day` bound prunes no
   granule. A rows-read debt waives the bytes slope, but its twin may read at most 1.5 times the
   plain view's bytes. Over 90 days a twin may peak at most 1.1 times its plain view's memory,
   since identical SQL measured within 6% run to run. A twin whose debt waives memory may peak at
   most 1.5 times; `coding_session_events` measured up to 1.06 times. A peak at or under 16 MiB is
   the query's fixed cost, so `billing_events`' twin is not failed for peaking above its view
   there.
6. **Memory, measured in CI on 1103bc1ab0d** (`lwql-history-bounded`, 90-day read, twin against
   plain MiB): `traces` 43.9 / 201.9, `evaluations` 39.5 / 172.1, `simulations` 45.1 / 180.5,
   `experiment_run_results` 52.1 / 936.2, `gateway_request_spend` 59.9 / 926.1. `traces` peaks
   5.9 MiB on both the short and the long history. The #10525 numbers above measured the old
   shape. A limit-refusal hint on a month time column now writes the bound as
   `toYear(X) * 100 + toMonth(X)`, closing #10596.

## Amendment 2026-12-18: trace subqueries follow the pass's traces

Online evaluation conditions such as Tool called, Conversation ended and Evaluation result write
`TraceId IN (SELECT TraceId FROM spans|evaluations WHERE ...)`. The 2026-11-24 rewrite cut only
the statement's FROM view, so each subquery read the whole project. Measured on 240,000 traces,
1.92M spans and 720,000 runs under the 200 MB cap: a 500-trace page read every span (67 to 76 MB)
or every run (104 MB), growing with the project.

1. **The pass cuts each trace subquery too.** When the outer read is cut, a `TraceId [NOT] IN
(subquery)` on the outer trace, in WHERE or PREWHERE under any boolean, gets
   `TraceId IN (<the pass's traces>) AND (<its WHERE>)`. The outer pass keeps only those traces,
   so the set is exact for every row it returns. A subquery that groups, limits, joins or has no
   WHERE is left as written. `spans` is read with `FINAL`, so the condition reaches its read.
2. **`evaluations` gets a trace-ids twin, cut by key.** Its `LIMIT 1 BY` is keyed by evaluation,
   and a run's `TraceId` can be filled after its first version, so a cut by trace could drop the
   older versions of a kept key. `traceIdsCut: "keyed"` keeps every version of each key with any
   version on the traces: `(TenantId, EvaluationId) IN (SELECT ... WHERE TraceId IN (...))`.
3. **Measured after**: the spans page 19 MB and 6,666 rows; see
   `lwql-pass-subquery-memory.integration.test.ts`, which holds each at half the cap.
4. **Rollout**: `evaluations__ids` is a new granted view, listed in `lwql-unfiltered-views.txt`,
   which the private render reads from the same image that writes the grants. The blocking step
   `analytics:reprovision-lwql-evaluations-ids-twin` has the reconciler create it on upgrade. Until
   it exists, the pass reads the statement as written.

## Amendment 2026-12-22: the twin is read inside a pass's time window

A pass with a start time (ADR-244) reads each view as `(SELECT * FROM <view> WHERE <window>) AS
<name>`. The 2026-11-24 rewrite looked for a plain table in FROM, so it left such a pass as
written, and its page read merged the text of every trace the project had.

1. **The rewrite looks inside the window.** When FROM is exactly that subquery (a plain `*`, one
   plain table, a WHERE and nothing else), the twin replaces the table inside it. The window stays
   above the twin, so a trace id outside it still returns nothing. Trace subqueries whose view is
   inside a window are cut the same way. Any other FROM subquery is left as written.
2. **Rows do not change.** The twin keeps every version of a trace or none, and the window applies
   after the dedup, as before.
3. **Measured on ClickHouse 26.8** (26,000 traces over 26 weeks, 16 KB of text each, 78 parts,
   1 GB cap): a 10-trace page with a 7-day window failed at 973 MB as written, and takes 5.7 MB
   through the twin. ClickHouse 26.9 moves the filter below `LIMIT 1 BY` by itself, so the two
   cost the same there.

## Amendment 2026-12-23: a windowed twin for counting and listing a period

A batch-level online evaluation and the cost estimate count and list the traces of a period before
any trace id is known, so no trace-ids twin can serve them. The view picks each trace's newest
version before the statement's dates apply, so one day read the whole project.

1. **`traces` gets a windowed twin**, `traces__window(lwql_window_from, lwql_window_to)`. Its dedup
   keeps `(TenantId, TraceId) IN (SELECT TenantId, TraceId FROM trace_summaries WHERE OccurredAt
BETWEEN from AND to)`: every version of each trace that has any version between the dates.
2. **Exact.** Dates put straight on the read would drop a newer version that moved out of the
   period and count the older one. The set only names traces; the newest version is picked from
   all their versions, and the statement's own WHERE decides on it. A trace whose newest version is
   inside is always named, by that version. Both dates are inclusive, so the set is never smaller
   than the statement's own period.
3. **Which reads.** A read of `traces` in a SELECT whose WHERE bounds `OccurredAt` below and above
   with values that hold for the whole query. With one bound the statement is sent as written: an
   open-ended set names most of a project.
4. **Measured on ClickHouse 26.8** (3 million traces over 60 days, 4 threads, a condition on an
   attribute, the slower of repeated runs):

   | Read           | As written      | Windowed twin  |
   | -------------- | --------------- | -------------- |
   | keys, 1 day    | 9.4 s, 590 MiB  | 1.2 s, 52 MiB  |
   | count, 1 day   | 7.7 s, 572 MiB  | 0.7 s, 49 MiB  |
   | keys, 7 days   | 8.5 s, 573 MiB  | 2.8 s, 260 MiB |
   | count, 7 days  | 13.0 s, 572 MiB | 2.3 s, 270 MiB |
   | keys, 30 days  | 12.1 s, 566 MiB | 6.2 s, 640 MiB |
   | count, 30 days | 8.8 s, 601 MiB  | 6.5 s, 644 MiB |

   Thirty days name half this project, so that read is faster but not smaller.

5. **Rejected.** A date bound on the read itself, by decision 2. The two-stage set of the keyed
   floor used slightly less memory and was slower at every period. Reading the ids from
   `trace_analytics`, ordered by time, cost about the same.
6. **Too many traces for the memory limit.** The set of trace ids is held in memory. Measured with 5
   million traces, 32-character ids, and the shipped 1 GB and 4 threads:

   | Traces in the period     | As written       | Windowed twin    |
   | ------------------------ | ---------------- | ---------------- |
   | count, 1.67 million of 5 | refused, 953 MiB | answers, 696 MiB |
   | count, 3.06 million of 5 | refused, 953 MiB | refused, 953 MiB |
   | keys, 5 million of 5     | answers, 570 MiB | refused, 948 MiB |

   What the read as written needs follows the table's unmerged parts (14 in the first two rows, 5 in
   the last), so neither read is always the smaller. A count, key or sample refused for memory is
   sent as written, and that period skips the twin for ten minutes, since each refusal takes
   seconds. A period's length is no limit to choose by: it does not tell how many traces it holds.

7. **Instants are UTC.** Both parameters are `DateTime64(3, 'UTC')` and the arguments are cast to
   it. ClickHouse passes a view's argument as text, and local text names two instants in the hour a
   clock change repeats.
8. **Read as written.** A probe returns no row, and the twin would build its set to plan it. Traces
   on the right of an ASOF JOIN are the candidates for the nearest match, which is picked before
   the WHERE applies; the floor twins leave that read alone too.
9. **Rollout.** The twin is a new granted view, listed in `lwql-unfiltered-views.txt`. The blocking
   step `analytics:reprovision-lwql-traces-window-twin` has the reconciler create it on upgrade.
   Until it exists, a pass reads the statement as written.
