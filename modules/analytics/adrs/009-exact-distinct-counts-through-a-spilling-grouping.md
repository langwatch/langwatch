# ADR-009: Stock widgets count distinct traces exactly through a grouping that can spill, and up-loops no longer gathers its repeats

**Date:** 2026-12-07

**Status:** Accepted. Partly supersedes ADR-004 decision 8: its gathers of loops and of retries.
Amended 2026-12-14: decisions 6 and 7, the spend comparison and the rollout checks.

## Context

tasks#1187: on two production projects, `up-loops/steps` peaked at about 925 MB and another stock query
at about 912 MB, against the 1 GB `maxMemoryUsageBytes` of the LangWatchQL profile. ADR-004 decision 8
shaped `up-loops` to run its heavy parts one after another: `unfoldedRows` gathers the candidate loop
calls, then gathers each of loops and retries whole before the union. `daily` then counted traces with
`uniqExactIf(TraceId, …)` and `steps` with `uniqExact(TraceId)`. This is the gathered form.

Two things held memory that a cap cannot spill:

1. A gather is a scalar `groupArray`: every repeat row, all at once, until the outer query reads it.
2. A `uniqExact` state holds every distinct value of its group. `max_bytes_before_external_group_by`
   spills a `GROUP BY` by writing its groups to disk in partitions by key, but one group's state is a
   single value: a bucket's set of distinct traces cannot be split across partitions, so it stays whole
   in memory however large it grows.

Approximate counts (`uniq`, `uniqCombined`, `uniqHLL12`, `uniqTheta`) are not an option: the widgets
promise exact counts. `count_distinct_optimization` rewrites `count(DISTINCT x)` into a grouping by `x`
only for a query with no outer `GROUP BY`; `daily` counts per bucket and `steps` per step, so it does
not apply.

## Decision

1. **An exact distinct count is a grouping by the counted key, then a count.** The inner query groups
   by the key (hashed with `sipHash128`) and the outer counts its rows. Each key is its own group, so the
   inner `GROUP BY` can spill at the profile's threshold like any other, and the count stays exact. That
   is reasoned, not measured here: no run below reaches the threshold (about 140k groups for `daily`,
   420k for `steps`, a few MB, against a scaled threshold near 256 MB). The measured saving comes from
   removing the two outer gathers in `up-loops`.
2. **`up-loops` streams loops and retries into the union** (`breaks-queries.ts`, `REPEATS`); the two
   outer gathers are gone.
   - `daily` groups by bucket, looped and `sipHash128(TraceId)`, summing cost and unpriced spans, then
     takes `countIf` and `sum` by bucket.
   - `steps` groups by `step` and `sipHash128(TraceId)`, then counts by step, ordered by
     `traces DESC, step ASC`. One row per step and trace, so a trace that repeats a step in several
     retry groups, or both loops and retries it, counts once. The name breaks a tie at rank 3, which
     the gathered form left to chance.
   - `repeated` counts the repeat traces that are also in the period's traffic, each once: the
     card's share over `totals`. It unions the repeats' trace keys (tag 1) with the traffic's (tag 2:
     each trace whose first `trace_metrics` row is in the period, found by `firstRowOfEachTrace`, not
     an `IN`), groups by `sipHash128(TraceId)` and counts the groups holding both tags. A trace rooted
     before the period, or with no `trace_metrics` row, can repeat in it but is not traffic, so the
     share never passes all requests. Summing `daily` counted a trace once per kind and bucket, so a
     trace that both loops and retries counted twice. It streams the same repeats as `daily`, so its
     peak is of the same order; the headroom test measures it below the cap, but has no gathered form
     to compare it with.
3. **The candidate loop calls stay gathered, on purpose** (ADR-004 decision 8): the grouping that finds
   loops then never runs while `spans` is read. Measured below, it fits; streaming it, or gathering
   128-bit keys in place of strings, is the next step only if production shows it dominates.
4. **The spans read is unchanged.** Its cost is the same in both forms (below).
5. **`up-loops/totals` still counts with `uniqExact`**; this pattern is how to move it once a
   production read shows it needs it.
6. **The spend comparison counts conversations through the grouping too** (amendment 2026-12-14).
   tasks#1187's second query at 912 MB is, by timing, `ck-kpis/spend` (the same SQL as
   `cost-verdict/spend`) or `ship-rollout/checks`; production cannot be read to tell which, so both
   change. Spend held two `uniqExactIf` states over the conversation key, one a period, neither
   splittable. It now groups each trace's first row (`firstRowOfEachTrace`, unchanged) by
   `trace_conversation`, taking `max(at >= start)` and `max(at < start)` and each period's
   `sumIf` of cost, then counts the groups of each period and sums their costs. A conversation
   counts in a period exactly when one of its traces' first rows is in it, as before; a cost sum is
   NULL exactly when no trace of the period is priced, as before.
7. **The rollout checks bound their evaluation read by a constant** (amendment 2026-12-14). Their
   only bound on `evaluation_metrics` was `e.OccurredAt >= before_start`, a `WITH` alias the floor
   rewrite cannot carry (ADR-005 decision 4), so the in-tuple dedup held every evaluation the project
   ever ran, a set that cannot spill. Past the guard `changed_at` is in the period, so
   `before_start >= start - 7 days`; the added `e.OccurredAt >= subtractDays(start, 7)` drops no row
   and sends the read to its floored twin, as ADR-010 did for the traces. The join stays: the
   profile runs it as `grace_hash`, which already spills its right side at `maxBytesInJoin`.
   `trace_evaluation_metrics` was not taken: it keeps one row per evaluation where main's join
   counts a check once per `trace_metrics` row of its trace in a window, and it carries the
   evaluation's copy of the trace's topic, so its rows are not exactly main's.

## Evidence (local)

`stock-widgets-memory-headroom.integration.test.ts`, `clickhouse-server:26.8.34.13`, the restricted
identity at a 512 MiB cap with spill and join thresholds scaled to it. Seed: 100,000 traces over 30
days, 30% from another source, each with 20 retried model calls and one 3-call tool loop (4.6M spans a
table).

| `up-loops/daily` and `steps`       | Peak                                     |
| ---------------------------------- | ---------------------------------------- |
| the gathered form (before ADR-009) | 498.4-503 MiB, stopped at the cap in 6/6 |
| this form                          | 314.3-322.8 MiB, every run answered      |

In one local run, the gathered form was run 3 times per query (6 runs) and stopped at the memory
limit every time; this form was run 5 times per query (10 runs) and answered every time. The test
now runs both forms 5 times per query, and its printed table carries each run's numbers. The median
ratio is 0.63, a run stopped at the memory limit
counted at the cap. Each part run alone under the same cap, 3 runs each:

| Part                                       | Peak        |
| ------------------------------------------ | ----------- |
| source-filter sets only                    | 8-12 MiB    |
| the plain filtered `spans` read, 4 threads | 188-191 MiB |
| the same read, 1 thread                    | 71.6 MiB    |
| `LOOP_CALLS` (the gather kept)             | 308-315 MiB |
| retries                                    | 265 MiB     |
| loops and retries, unioned                 | 316-324 MiB |

The read's cost is per-thread buffering, the same for both forms, so the gathers, not any spilling,
are what separate them. `lwql-stock-widgets-memory-headroom-row-equality.integration.test.ts` proves both forms return the
same rows, against the gathered form's SQL frozen in `stock-widget-queries.memory-headroom-baseline.json`.

### Decisions 6 and 7

`lwql-stock-widgets-spend-checks-memory-headroom.integration.test.ts`, the same identity at
production's 1 GB cap. At 256 MiB both spend forms stopped at the limit after 1.8M of the seed's
5M rows: under compatibility 25.10 the `trace_metrics` view's `LIMIT 1 BY` keeps a key per row
read, and the first-row grouping spills only at half the cap, so the part both forms share filled
the cap before main's distinct states were built. Seed: 2.5M traces in each 30-day period, each
sharing a conversation with its counterpart in the other but every tenth; and a release with
100,000 traces in each week around it and 3M evaluations 65 to 150 days old. Main's form, frozen
in `stock-widget-queries.spend-checks-baseline.json`, and this form run 5 times each: see the test's
printed table in CI for each run's peak and ending. It asserts this form answers every run and
each median is at most 0.85 of main's, a run main stopped at the memory limit counted at the cap.
`lwql-stock-widgets-spend-checks-row-equality.integration.test.ts` proves both forms return the
same row under each source list, over an empty week too.

## Consequences

- One more subquery level for each count, within the validator's `maxSubqueryDepth` of 8
  (`rules/langwatch-ql-policy.rules.ts`), which `stock-widget-validation.unit.test.ts` applies to
  every stock query. `repeated` takes one more for its union with the traffic: counted by hand, its
  deepest path, a loop candidate's sources lookup, is at the ceiling.
- A grouping that spills (not reached in the runs above) trades memory for disk and time; the 60 s cap
  still bounds it.
- The production numbers (before and after, on the reference projects) are tasks#1187's evidence, not
  this ADR's; if `LOOP_CALLS` still dominates there, decision 3 is revisited.
- The memory alert reads `lwql_queries_total{outcome="query_memory_exceeded"}`. The app writes each
  caller's series at 0 when its telemetry starts, rather than relying on the metrics backend to ingest
  a zero at a counter's created timestamp, which is not confirmed on the production datasource.
