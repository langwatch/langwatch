# ADR-005: A read bounded below on evaluation_metrics.OccurredAt deduplicates only from that bound

**Date:** 2026-11-11

**Status:** Accepted

## Context

`evaluation_metrics` reads `evaluation_analytics`, whose sort key is
`(TenantId, OccurredAt, EvaluationId)`. `OccurredAt` changes between versions of one evaluation,
so `FINAL` keeps several rows per evaluation, and the view keeps the latest with an in-tuple dedup:
`(TenantId, EvaluationId, UpdatedAt) IN (SELECT TenantId, EvaluationId, max(UpdatedAt) ... GROUP BY
...)`. That subquery has no time bound: it groups and holds every evaluation the project ever ran.
The attribution widgets (`att-table/passRates`, `att-change/units`) ran out of memory (code 241)
on a large project even with spill on (ADR-004).

A ClickHouse view cannot see its caller's `WHERE`, so the bound cannot reach the subquery through
the view alone. Pushing both bounds would also be wrong: a version inside the window whose newer
version moved past the window's end would become the latest.

## Decision

1. The fold writes `OccurredAt` as the running max of an evaluation's event times
   (`AbstractFoldProjection.apply`, `LastEventOccurredAt`), and `UpdatedAt` strictly increases.
   So the latest version's `OccurredAt` is at or after every older version's. A catalog entry
   declares such a column as `dedup.floorColumn`; `evaluation_metrics` declares `OccurredAt`.
2. For each such view, provisioning creates a parameterised twin, `<view>__floor`, granted beside
   the view. Its dedup reads only versions at or after `{lwql_floor}` and its rows are those at or
   after it. With 1., the twin returns exactly the view's rows with `OccurredAt >= lwql_floor`: an
   evaluation whose latest version is at or after the bound keeps that version in the set, and one
   whose latest is before it has no version there.
3. The twin keys its set by `sipHash128(TenantId, EvaluationId)`, 16 bytes a row. Two evaluations
   of one project would have to collide in 128 bits to merge; that is not a practical risk.
4. The executor (`floorLangWatchQLDedup`, after the member-window scope) sends a reference to the
   twin only when the same SELECT has a top-level `AND` conjunct `OccurredAt >= x` (or `>`, either
   way round) on that reference, where `x` reads no column, no subquery and no NULL, and calls only
   query-constant functions from an allow-list (`now`, `today`, `toDateTime`/`toDateTime64`,
   `toDate`, `CAST`, `plus`/`minus`, `dateDiff`, `add*`/`subtract*`, `toInterval*`, `toStartOf*`):
   each is one value for the whole query, so the twin's argument and the `WHERE` agree. The column
   is qualified by the reference's alias, or bare when the view is the only table and no alias
   shadows it; a qualifier that is also a SELECT alias is not taken. The reference must not be on
   the outer side of a join. Anything else (an upper bound only, a bound on another column, no
   window, an `OR`, a `LEFT JOIN`'s right side, a `WITH` of the same name, a database-qualified
   name without an alias) keeps the whole-history dedup.
5. The twin's parameter is `DateTime64(3)` with no zone, which ClickHouse reads as server-local
   time. A bound in another zone (`toDateTime('...', 'Asia/Tokyo')`) would be read as a different
   instant and drop rows, so the argument is `toTimeZone(toDateTime64((x), 3), timezone())`: the
   same instant in the server's zone, under `session_timezone` too.
6. **Assumption: a newer version of an evaluation never has an earlier `OccurredAt`.** Decision 2
   holds only while it does. If a refold ever wrote a newer version with a lower `OccurredAt`, that
   fold change would have to drop `floorColumn` from the catalog in the same change.
7. If the twin is absent (a rolling deploy, before provisioning creates it), ClickHouse refuses the
   floored statement as unknown; the executor then sends the statement as written once, so the read
   answers from the whole-history view. A missing view still refuses as unavailable. The same
   holds when the twin exists but its grant has not landed yet: ClickHouse refuses it for access
   (ACCESS_DENIED, provisioning incomplete), and the executor sends the statement as written once,
   with a warning. A view the member is denied still refuses as provisioning incomplete.

## Risks

- **Projection replay.** `UpdatedAt` is the replay's clock, so every replayed version is newer than
  every stored one. A replay whose final `OccurredAt` is lower than the stored maximum (events lost
  to retention, a reordered stream, or a partial replay stopped mid-way) breaks 6.: for a bound
  between the two, the twin keeps the stale stored version while the whole-history view drops the
  evaluation. A replay of `evaluation_analytics` must either reach every event or drop
  `floorColumn` until the table is settled.
- **A late event outside the fold's read window.** Once the Redis fold cache no longer holds an
  evaluation, the fold reads its stored row back within `occurredAt ± 7 days` of the incoming
  event, filtered on the row's `OccurredAt`, and trusts an absent read (`trustAbsentMiss`, no
  retry). An event that occurred more than seven days before the stored `OccurredAt` misses the
  row, folds from `init()`, and writes a newer version at its own earlier time. That breaks 6. as
  replay does. Not fixed here; the fold is evaluation's.
- The running max is written by `AbstractFoldProjection.apply`
  (`packages/eventing/src/projections/abstractFoldProjection.ts`). Given the stored state, it holds
  for events accepted out of order and across a read-back:
  `modules/evaluation/process/src/__tests__/evaluation-analytics.occurred-at-running-max.unit.test.ts`.

## Consequences

- The attribution widgets' evaluation read holds the window's evaluations, not the project's
  history. On ClickHouse 25.10, 1 GB cap, no spill, 4 threads, 2M traces and 4M evaluations over
  60 days: `att-table/passRates` 464 MB (main's form: out of memory), `att-change/units` 644 MB
  (main's: 840 MB to out of memory). At 4M traces and 8M evaluations `att-change/units` still
  reaches the cap.
- A user's LangWatchQL that bounds `evaluation_metrics` below on `OccurredAt` gets the same benefit
  with no change to its SQL; its rows are unchanged.
- The twin is an app-owned relation: drift checks recreate it when it is missing or lacks a column
  of its view. ClickHouse lists no columns for a parameterised view, so the twin is judged by its
  view's and drifts with it. The restricted identity may read it.
- It is not in the catalogue, so the validator's table allow-list refuses every caller reference to
  it (by name, quoted, qualified, aliased, nested, joined, in a union); a call with arguments is
  refused as a table function. Only the executor's rewrite reaches it.

## Amendment 2026-12-11: a join's derived relation takes the floor too

`coding_session_events` reads its `Attributes` through a `LEFT JOIN` to a derived relation
(`join.select`) that groups every prompt and declaration of the tenant per session, with no time
bound. The caller's window cannot reach it, so reading `Attributes` over even one minute ran out of
memory (code 241) on a tenant with long history. The view's `FINAL` dedup needs no floor.

1. `join.select` takes the twin's bound as a second argument. Given one, the derived relation may
   read only what the primary's rows at or after it join to.
2. A view gets a floored twin when it declares `dedup.floorColumn` and either its dedup strategy is
   floored (as before) or it has a `join.select`. `coding_session_events` declares `TimeUnixMs`,
   which is in its dedup key, so no version of a row moves across the bound.
3. Its derived relation keeps the sessions with a row at or after the bound:
   `(TenantId, SessionId) IN (SELECT TenantId, SessionId FROM <table> WHERE TimeUnixMs >= bound)`.
   It still reads each such session's declarations from all time, so a set declared before the
   window still governs the rows inside it, and every row at or after the bound carries the set the
   view gives it. The twin does not cut rows before the bound; the caller's own bound, which the
   rewrite requires (decision 4), drops them. The sessions are read from the bound on, not to the
   window's end: a lower bound is all the twin is given, and the extra sessions only cost their own
   declarations.

## Amendment 2026-12-14: one row per declaration

The relation above held each session's declarations as arrays, copied onto every row it joined, so
memory grew with the square of a session (code 241 at 2,000 turns). It now has one row per
declaration: its set, `TimeUnixMs` when it takes effect and `Until` when the next one does (NULL for
the last). The `ON` adds `declared.TimeUnixMs <= src.TimeUnixMs AND src.TimeUnixMs < Until`, a NULL
`Until` matching every later row; a row no declaration governs keeps the set stored on it. A start
moves back only to a prompt later than the previous declaration, and a missing prompt never moves
one, so starts never decrease, the intervals never overlap and no row joins two. The twin keeps only
declarations whose `Until` is after the bound or NULL: any other one ends before every row the
caller's bound keeps.

Both relations the view joins take this form: the session events, and coding-agent's declarations
copy, read `FINAL` once it is filled (decision 9 of the amendment "a FINAL view floors before the
merge").

## Amendment 2026-12-11: a keyed floor reuses the hashed set

A view whose floor column can fall between versions (`traces`, `evaluations`, `simulations`,
`coding_sessions`) takes a keyed floor instead of this ADR's stable one: the same 16-byte
`sipHash128` set, cut on the tenant and the dedup keys (the `LIMIT 1 BY` keys, or the in-tuple
grain) rather than on the grain and version. Decision 2's monotonicity is not needed there.
`traces` is behind `release_lwql_keyed_floor`; the other three are behind
`release_lwql_keyed_floor_more_views`, off until a memory measurement. Reasoning and
measurements: ADR-006, amendment 2026-12-11.
2026-12-14: the owner asked for no switch; `release_lwql_keyed_floor` is deleted and traces' keyed
floor is always on; `release_lwql_keyed_floor_more_views` still gates the other keyed views.

## Amendment 2026-12-14: a FINAL view floors before the merge

`spans` reads `stored_spans` (`ReplacingMergeTree(StartTime)`, partitioned by
`toYearWeek(StartTime)`, ordered by `(TenantId, TraceId, SpanId)`) with `FINAL`. The caller's
bound on `StartTime` prunes whole weeks, but `FINAL` still merges every version in the weeks it
keeps before the bound filters them, since `StartTime` is not in the sort key. A one-hour read of a
`SpanAttributes` key on a large tenant ran past the 1 GB per-query cap (code 241).

1. A view read with `FINAL` and no join gets a floored twin when it declares `dedup.floorColumn`.
   The twin reads its table as `FROM <table> AS src FINAL PREWHERE src.<floor> >= {lwql_floor}`.
   ClickHouse evaluates `PREWHERE` before `FINAL` by default, so only the versions from the bound
   take part in the merge, and the map columns are read only for the granules that hold them.
2. `spans` declares `StartTime`, its version column. The engine keeps, per key, the version with
   the highest `StartTime` (the last insert on a tie). The filter drops only versions below the
   bound. A key whose survivor is at or after the bound keeps it and every tied copy, so the merge
   picks the same row. A key whose survivor is below the bound has every version below it, so it
   has no row, and the view under the caller's bound has none either. The twin therefore returns
   exactly the view's rows with `StartTime >= lwql_floor`, with no monotonicity assumption beyond
   the engine's own: decision 6 holds by construction.
3. The same holds whether `FINAL` merges within each partition or across them: the argument is per
   key over whichever versions are merged together.
4. A view with a join keeps `FINAL` unfloored: `PREWHERE` beside a join is not the same filter on
   every join kind. `coding_session_events` keeps its derived-relation floor (amendment above).
5. If a server applies `PREWHERE` after `FINAL` (`apply_prewhere_after_final`), the twin still
   returns the same rows, as the caller's bound would; it only loses the memory saving.
6. `spans__floor` is granted beside the view like every other twin: the rendered access model
   derives its twins from the catalog. Until a deployment grants it, the executor sends the
   statement as written (decision 7), so the read behaves as before rather than failing.

Not measured on production-sized data: CI proves the rows, not the memory.

2026-12-15, extended for rollups and the declarations copy. Reason: the code floors both, and
this amendment did not say why that is exact.

7. **A rollup floors before its `GROUP BY`.** `simulation_metric_rollups` reads an
   `AggregatingMergeTree` partitioned by `PartitionMonth`, a plain YYYYMM column holding
   `toYYYYMM(max(OccurredAt))`. Its twin reads `PREWHERE PartitionMonth >= toYYYYMM(lwql_floor)`
   before the `GROUP BY` that merges the states. A caller writes the month bound as
   `toYear(X) * 100 + toMonth(X)`; the rewrite passes its first day as `lwql_floor`.
8. **Cutting older partitions is exact.** The states merge with `argMax` by `OccurredAt`, and a
   key's newest state carries its highest `OccurredAt`, so it sits in the key's highest
   `PartitionMonth`. A key whose newest state is in a kept month keeps it; one whose newest state
   is in a cut month has no state in a kept month, and the caller's own month bound drops it from
   the view too.
9. **The declarations copy is read only once filled.** `coding_session_events` joins
   `coding_agent_session_declarations`, a copy a materialised view fills from the events table.
   Until the copy holds its fill mark, written after the backfill, the floor subquery reads the
   events table, so a half-filled copy never drops a session's attributes. Provisioning renders
   the copy's body only on a server holding the mark. A private or SQL-mode server switches at
   its next deploy; the shared cloud server's reconvergence check switches it within 5 minutes.
