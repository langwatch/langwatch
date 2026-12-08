# ADR-009: Stock widgets count distinct traces exactly through a grouping that can spill, and up-loops no longer gathers its repeats

**Date:** 2026-12-07

**Status:** Accepted. Partly supersedes ADR-004 decision 8: its gathers of loops and of retries.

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
   - `steps` groups by `sipHash128(step, TraceId)` with `any(step)`, then counts by step, ordered by
     `traces DESC, step ASC`. One row per step and trace, so a trace that repeats a step in several
     retry groups, or both loops and retries it, counts once; the hash keeps the key 16 bytes, not two
     strings. The name breaks a tie at rank 3, which the gathered form left to chance.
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
5. **Only `up-loops` changes here.** `up-loops/totals` and the spend comparison still count with
   `uniqExact`; this pattern is how to move them once a production read shows they need it.

## Evidence (local)

`stock-widgets-memory-headroom.integration.test.ts`, `clickhouse-server:26.8.34.13`, the restricted
identity at a 512 MiB cap with spill and join thresholds scaled to it. Seed: 100,000 traces over 30
days, 30% from another source, each with 20 retried model calls and one 3-call tool loop (4.6M spans a
table).

| `up-loops/daily` and `steps`       | Peak                                     |
| ---------------------------------- | ---------------------------------------- |
| the gathered form (before ADR-009) | 498.4-503 MiB, stopped at the cap in 6/6 |
| this form                          | 314.3-322.8 MiB, every run answered      |

The gathered form was run 3 times per query and stopped at the memory limit every time; this form
was run 10 times and answered every time. The median ratio is 0.63, a run stopped at the memory limit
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
