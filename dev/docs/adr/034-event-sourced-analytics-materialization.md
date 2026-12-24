# ADR-034: Event-Sourced Analytics Materialization

- **Status:** Accepted
- **Date:** 2026-06-20
- **Supersedes:** the abandoned Postgres app-rollup (sign-collapsing + HLL/t-digest sketches — wrong layer).
- **Amended by:** [ADR-066](../../../packages/eventing/adrs/066-clickhouse-cached-projections.md) — the slim fold's store-continuity mechanism (`refoldOnStoreMiss` + `RedisCachedFoldStore`) is replaced by the ClickHouse-cached read-back store (the store reads its own last committed state; it never refolds from `event_log` on the hot path). The analytics-materialisation shape decided here — slim fold + additive rollup — is unchanged.
- **Behavioural contract:** [specs/analytics/event-sourced-analytics-materialization.feature](../../../specs/analytics/event-sourced-analytics-materialization.feature)

## Context

Custom graphs and threshold triggers read analytics by aggregating over time. Today that re-scans + re-dedups `trace_summaries` on every render — wide rows, `ORDER BY (TenantId, TraceId)` (wrong for time scans), un-deduped `stored_spans` joins pulling heavy `SpanAttributes`, `quantileExact` over raw rows. "Huge queries all the time," and threshold triggers poll that path on a 3-minute K8s cron.

We want analytics + triggers cheap and real-time, using ClickHouse's native engines, with the **idempotency the platform actually requires**: delivery is at-least-once and replay re-applies events ([Eventing framework](../../../packages/eventing/adrs/20260820-eventing-framework-boundary.md), [ADR-022](./022-event-log-source-of-truth.md), [ADR-015](../../../packages/eventing/adrs/015-projection-replay-coordination.md)). This is the materialization for **traces, evaluations, scenarios, experiments** — a shared primitive, traces first.

## Decision

Two ClickHouse projections off the event log, per aggregate.

### 1. Slim table — `<x>_analytics` (the per-aggregate truth)

A **fold projection** writes the latest state per aggregate into a slim, time-sorted `ReplacingMergeTree(UpdatedAt)`.

> **Shipped divergence:** the sketch called this `ReplacingMergeTree(Version)`; the shipped engine dedups on `UpdatedAt` (ClickHouse rejects `LowCardinality(String)` as a version column, and `UpdatedAt` matches `trace_summaries`'s convention — `Version` stays as a schema-snapshot tag). See Implementation status for details.

**Idempotent and replay-safe by construction** (re-fold → same canonical state → readers dedup by latest UpdatedAt per aggregate id) — the platform's required contract, and identical to how `trace_summaries` already behaves. Holds **every dimension** (including the late/derived ones — topic, origin, user, conversation, model, …) and every metric scalar. Serves **percentiles, min/max, any dim-grouped query, slim-supported filters** (unsupported filters fall back to the legacy table — see Read routing) — ~10–50× cheaper to scan than `trace_summaries` (slim rows, time-leading sort).

**Fold-state continuity** _(amended by [ADR-066](../../../packages/eventing/adrs/066-clickhouse-cached-projections.md))_. Continuity is the store's job: the fold reads back its own last committed state from the platform ClickHouse-cached store (Redis read tier, ClickHouse point read on a miss), so the durable row must round-trip the fold's working state — the slim analytics columns ride alongside that lossless state, never in place of it. The original design here was different — the slim row was deliberately lossy, and a cache miss rebuilt state from `event_log` via the framework's refold option — and we don't do that anymore: replaying an aggregate's history on the delivery path is an unbounded read that starved ClickHouse merges and caused the 2026-07-23 outage; the read-back store removes the need for it. What stands unchanged: the slim fold is an independent projection with its own queue/retry lifecycle — one event fans out to two projections at the dispatch layer, each owning its own store — and `event_log` is read only by the offline replay tool (ADR-015). _(These folds are ADR-066's remaining pillar-1 adopters; the lossless-row migration is sequenced there.)_

### 2. Rollup — `<x>_analytics_rollup` (the additive fast-path)

An `AggregatingMergeTree` fed by **per-span increments** — `SimpleAggregateFunction(sum, …)`.

> **Shipped divergence:** the sketch called for `sumState`/`uniqState`; the shipped rollup uses `SimpleAggregateFunction(sum, …)` so the app inserts plain numbers and reads plain `sum(…)` (no `sumMerge`, no binary state on the wire). `uniq`-shaped columns (`TraceUniq`, `UserUniq`, `ConversationUniq`) and `FirstTokenSum` (root-span-only, not derivable per-span) were dropped; distinct-count and percentile queries route to the slim table per the read-routing predicate. Plain per-bucket trace counts survive additively as **`TraceCount` — 1 per root span** (root-ness is final at span-write and a trace has exactly one root, so no uniq state is needed) — the denominator for per-trace averages and, later, error rate.

Each span contributes its own metric value; trace duration = the root span's value, 0 on the rest. **No signs, no collapsing, no settle.**

**Why per-span (not per-trace).** A per-trace source _mutates_ — a trace becomes N versions as spans land, an MV over it fires N times → every trace N×-wrong (systematic). A **span is a single immutable event**, processed once; the only repeat is a rare crash/retry re-delivery → a fraction-of-a-percent of buckets, transient, non-systematic. **We accept that** (explicitly — it's negligible). Replay re-fires everything, so **replay = truncate the rollup and rebuild**, a deliberate op, not steady-state.

**Rollup keys = dims final at span-write only: `(TenantId, BucketStart[=span time], Model, SpanType)`.** A rollup key is stamped onto the increment when the span is written and can never be re-stamped. Topic is a _classified id_ computed after the spans. Origin is resolved _inside the fold_ and **flips** as spans arrive (a provisional `application` is overridden when the root span's real marker lands — see `trace-origin.service.ts:147-163`). Neither is final at span-write, so **neither can be a rollup key** — they live on the slim table. (Adding a late `0`-metric row for the resolved value does not move the already-summed cost off the provisional label; re-attributing it would require the signed correction we rejected.)

### Read routing (`getTimeseries`)

- additive `sum` **and ungrouped** **and** no filter → **rollup**
- `avg` → **rollup only ungrouped and only for metrics whose legacy column is non-nullable** (today: completion_time), computed as `sum(MetricSum) / sum(TraceCount)`; nullable-metric avgs (cost, tokens) stay on slim, whose one-row-per-aggregate shape reproduces CH `avg`'s NULL-skipping denominator
- percentiles, min/max, **every** group-by (model/topic/origin/user/…), slim-supported filters, distinct-counts → **slim table**; unsupported metrics/filters (events, blocklisted attribute keys, …) fall back to the legacy tables
- else → `trace_summaries` (the drawer's table, untouched) or `evaluation_runs` for eval-source metrics
- default to slim/raw on any doubt.

> **Shipped divergence:** the routing union is 6-way, not 3-way — both trace and eval sources ship with rollup + slim + legacy fallback. Cross-source series mix falls back to `trace_summaries`. Live in `pickAnalyticsTable` (see `routing/route-table.ts`); details in Implementation status.

**The rollup serves ungrouped reads only** (revised 2026-07-09). `Model` and `SpanType` are _sort_ keys — they keep the merged row count low — not read contracts. Grouping on them is not parity-safe for two independent reasons:

1. **Attribution flips from per-trace to per-span.** Legacy attributes a trace's _whole_ metric to every model the trace used — `arrayJoin(if(empty(Models), ['unknown'], Models))` over trace-level `TotalCost` — a choice `aggregation-builder.ts` documents as deliberate anti-double-counting. The rollup instead splits the metric across each span's own model. Both are defensible readings; they are different numbers, and they don't even agree on the total (legacy over-counts multi-model traces, the rollup totals exactly).
2. **Root-only columns collapse into one bucket.** `DurationSum`, `TraceCount` and `ErrorCount` are recorded on the _root_ span only. Root spans are usually workflow/agent spans carrying no model, so `sum(completion_time)` grouped by model puts ~100% of duration in the `'unknown'` bucket and reports `0` for every real model — and whether that happens depends on whether the customer wraps their LLM call in a parent span. Same query, different answer per SDK usage.

`metadata.model` therefore routes to the **slim** table, which is one row per trace with a `Models Array(String)` and trace-level metric columns — structurally what `trace_summaries` has, so `arrayJoin(Models)` reproduces legacy character-for-character (including the `'unknown'` bucket and legacy's `handlesUnknown` suppression of `HAVING group_key != ''`). `metadata.span_type` has no slim column at all (span type is per-span, slim is per-trace) and falls back to `trace_summaries`.

**Routing invariant:** each rollup's group-by set must remain a subset of its slim table's — trace and eval alike. Slim is strictly more capable; if a rollup can group by a key its slim cannot, the router has no safer table to fall to. Pinned by tests in `route-table.unit.test.ts`.

(The eval rollup keeps its group-bys: `EvaluatorType` and `Status` are final at evaluation-completion time and sit on the rollup's keying tuple, so they carry none of the per-span attribution hazard above.)

### Shared fleet

Generic fold + per-span-increment + read-routing machinery, parameterised per pipeline by field extractors. Traces first; evaluations, scenarios, experiments each plug in with their own `<x>_analytics` + `<x>_analytics_rollup`. Our own copy — **not** the governance substrate (ADR-018 maps to a _flat_ table; we map-with-aggregate, deliberately divergent).

> **Scope note (2026-07-07):** traces + evaluations ship; the
> scenario / experiment / suite write-side (the original Phase 7) was
> **pulled back** during stack review. Nothing reads those tables yet, and
> two of the three schemas already contained their own re-migration seed
> (the suite rollup keyed on BatchRunId because SuiteId is unavailable on
> the item event; the slim tables anchored on a per-event moving
> timestamp). Since replay rebuilds these tables from the event log
> whenever a real consumer lands, accumulating data early buys nothing —
> re-add each aggregate when a consumer names its columns.

## Trace fields

**`trace_analytics`** — `ReplacingMergeTree(UpdatedAt)`, `ORDER BY (TenantId, OccurredAt, TraceId)`:

```
keys:   TenantId, TraceId, OccurredAt, UpdatedAt (dedup), Version (schema tag)
dims:   TraceName, TopicId, SubTopicId, UserId, ConversationId, CustomerId, Origin, Models[], Labels[]
values: TotalCost, NonBilledCost, TotalDurationMs, TimeToFirstTokenMs,
        PromptTokens, CompletionTokens, CacheReadTokens, CacheWriteTokens, ReasoningTokens,
        TokensPerSecond, HasError, HasAnnotation
```

**`trace_analytics_rollup`** — `AggregatingMergeTree`, `ORDER BY (TenantId, BucketStart, Model, SpanType)`, fed per-span via an app-side map projection; every column `SimpleAggregateFunction(sum, …)`:

```
counts:  SpanCount, TraceCount (1 per root span), ErrorCount (root span)
sums:    CostSum, NonBilledCostSum, DurationSum (root span),
         PromptTokensSum, CompletionTokensSum, CacheReadTokensSum, CacheWriteTokensSum, ReasoningTokensSum
```

`TraceUniq`/`UserUniq`/`ConversationUniq` (uniq state) and `FirstTokenSum` (fold-time, not per-span) were dropped — distinct-counts and TTFT route to the slim table. Per-trace averages derive at read as `sum(MetricSum) / sum(TraceCount)` for the non-nullable metrics (see Read routing); `TraceCount` is also the future error-RATE denominator.

## Eval fields

**`evaluation_analytics_rollup`** — additive `SimpleAggregateFunction(sum, …)` bucketed by `(TenantId, BucketStart, EvaluatorType, Status)` (migration 00040), carrying `EvalCount, PassCount, FailCount, ErrorCount, SkippedCount, ScoreSum, ScoreCount`. `cardinality` maps to `sum(EvalCount)`; `avg` maps to `sum(ScoreSum) / nullIf(sum(ScoreCount), 0)` — a true weighted mean, not an average-of-averages; pass rate is `sum(PassCount) / nullIf(sum(PassCount) + sum(FailCount), 0)`. `min`/`max` are **excluded** (eval5014-P1): the naive `min/max(ScoreSum/ScoreCount)` per rollup row is the min/max of per-bucket averages, not the true per-eval extremum — they route to the eval slim table (one row per evaluation) instead.

**`evaluations.evaluator_type` is DELIBERATELY excluded from the eval rollup's group-by keys** (eval5014-002): the map projection's two-event (scheduled → completed) path has no fold-state access to lift the identity, so it emits `evaluatorType: ''` — grouping by it on the rollup would pile every two-event evaluation into a phantom "unknown" bucket. `evaluations.evaluation_status` is final at completion and stays safe to group by.

The eval rollup also enables `dedupeByIdempotencyKey`: eval terminal events are re-reported by design (deterministic ids, SDK retries), so without it every duplicate append would double-count the bucket — unlike the accepted per-span crash-retry noise on the trace side.

Since the group queue re-runs a job whose worker died (at-least-once, 2026-10-12), a re-run of the
same event can add its contribution to the trace and evaluation rollups a second time;
`dedupeByIdempotencyKey` catches two events sharing a key, not one event delivered twice. This rare
double count stays accepted noise (Alex, 2026-10-12).

## Consequences

- Native ClickHouse aggregation; no app-level summing of mutable state, no signs.
- **Accepted:** a rare crash/retry re-delivery double-counts one span's increment — negligible, non-systematic. **Replay rebuilds the rollup** (truncate-first); the slim fold needs no special replay handling.
- **Percentiles + every late/rich-dim grouping read the slim table**, not the rollup. The rollup is the additive, bounded-dim fast-path (the most common dashboards: totals/averages/error-rate over time ± model/span_type).
- Storage: slim table ~+5–10% of `trace_summaries`; rollup < 1%.
- Adding eval/scenario/experiment = field extractors + two migrations on shared machinery.

## Migration

1. CH migrations create `trace_analytics` + `trace_analytics_rollup`.
2. Both projections dual-tap **silently** (no read change). Reconstruct via **replay** (ADR-015) — slim fold re-applies idempotently; rollup is truncated and rebuilt.
3. Repoint `getTimeseries` behind a Project flag; reconcile vs the live path (~1 week).
4. Flip the flag; triggers move off the cron; keep the comparator as a tripwire.
5. **Done (2026-07):** every project cut over, so the K8s cron graph-alert path (`/api/cron/triggers` + `pages/api/cron/triggers/`) and the `release_es_graph_triggers_firing` flag were **removed** — the event-sourced path is now unconditional. See the Implementation status note below.

## Keep / drop (from the prior attempt)

**Keep, repointed:** recurring absence detection (now the ADR-052 scheduled process manager), `evaluateCustomGraphThreshold`, the trigger / notification / custom-graph services, and the active-trigger read model.
Graph-alert evaluation reads the unified slim projections and does not maintain a parallel `CustomGraphTriggerRollupBucket`, sign-collapsing store or graph-only projection pipeline.

## Related

[Eventing framework](../../../packages/eventing/adrs/20260820-eventing-framework-boundary.md), **[ADR-022](./022-event-log-source-of-truth.md) (event log source of truth)**, **[ADR-015](../../../packages/eventing/adrs/015-projection-replay-coordination.md) (projection replay coordination)**, [ADR-024](./024-cold-path-tiered-storage.md) (cold-path storage), and [ADR-052](./052-automations-on-process-manager-substrate.md) (graph-alert scheduling). ADR-018's governance substrate is deliberately not shared.

## Implementation status

Shipped on branch `feat/event-sourced-graph-triggers` as a stack of phase-scoped commits. Notes where what shipped diverges from the original sketch in this doc:

- **Slim engine** is `ReplacingMergeTree(UpdatedAt)`, not `ReplacingMergeTree(Version)`. `Version` is kept as a schema-snapshot identifier column; `UpdatedAt` is the dedup key (matches `trace_summaries`'s convention; ClickHouse rejects `LowCardinality(String)` as a `ReplacingMergeTree` version column).
- **Rollup uses `SimpleAggregateFunction(sum, …)`** (not `AggregateFunction(sum, …)` with `sumState`/`sumMerge`) so the app inserts plain numbers and reads plain `sum(…)`. As a consequence, `uniq`-shaped columns (`TraceUniq`, `UserUniq`, `ConversationUniq`) and `FirstTokenSum` (root-span-only; not derivable per-span) were dropped from the rollup; distinct-trace and percentile-style queries route to the slim table per the read-routing predicate instead. A plain additive `TraceCount` column (1 per root span) survives as the per-trace-average denominator — `avg` routes to the rollup only ungrouped and only for non-nullable legacy columns (completion_time today).
- **Per-span source for the rollup is an app-side map projection**, not a ClickHouse materialized view. Cost is a real per-span column on `stored_spans` (Phase 0 migration `00037`), populated by the same `SpanCostService` the trace-summary fold uses; the rollup map projection reads those typed columns directly.
- **Slim fold continuity** shipped as `refoldOnStoreMiss` + a RedisCachedFoldStore wrapper (lossy slim row, no read-back). That mechanism is retired by ADR-066 — see "Fold-state continuity" in the Decision — and these folds adopt the lossless read-back store per its sequencing; the refold option remains wired only until that migration lands. The **eval rollup** additionally enables the map-projection `dedupeByIdempotencyKey` option: eval terminal events are re-reported by design (deterministic ids, SDK retries), so without it every duplicate append double-counted the bucket — unlike the accepted per-span crash-retry noise.
- **Read routing** lives in `modules/analytics/process/src/routing/route-table.ts` (`pickAnalyticsTable`); the union is `"trace_analytics_rollup" | "trace_analytics" | "trace_summaries" | "evaluation_analytics_rollup" | "evaluation_analytics" | "evaluation_runs"`. Optional comparison reads use the LangWatch (PostHog) feature flag `release_event_sourced_analytics_read_tripwire`.
- **Graph triggers use Eventing post-event work**: a lightweight subscriber on the trace and evaluation pipelines evaluates activity with a five-second per-project debounce. Absence and resolve run through the scheduled `graphAlertSweep` process manager with the same source-aware pre-filter against the appropriate slim table; its no-data predicate remains exactly "would a zero value breach?" The subscriber and process manager run on the worker role, so a deployment must run the workers Deployment for graph alerts to fire.
- **Scenarios / experiments / suites** were originally built write-side only (Phase 7) and then **pulled back** during the 2026-07-07 stack review — see the Scope note under Shared fleet. Re-add each aggregate when a real consumer names its columns.
- **UI**: dashboard "Add alert" + the `/analytics/custom` page repoint at the automations drawer pre-filled with `prefilledGraphId` + `prefilledSeriesName` (Phase 5.2 + 8). The legacy `AlertDrawer.tsx` was verified unreachable and **deleted** in the housekeeping pass at the end of the stack. Automations drawer disables non-notify action cards when source = customGraph (server-side validation rejects them too).
- **Alert template data is graph-shaped, not trace-shaped**: `GraphAlertTemplateContext` carries the metric's recent numeric `history` (the buckets the threshold read — no extra query), a prebuilt `sparkline`, `previousValue` (preceding window, same aggregation), and a `graph.url` deep link pinned to the incident window. Preview, variable autocomplete, and test-fire render the same alert shape (`buildExampleGraphAlertTemplateContext` + `ALERT_TRIGGER_DEFAULTS`) so what the author sees matches what dispatch sends. Rendering the history as a PNG chart attachment was considered and deferred — it needs image hosting for Slack and CID inlining for email; `history` keeps that door open.

## Amendment (2026-11-12): span_analytics is written once, at write time

Owner decisions, 2026-11-12: "Re-sent spans: first copy wins." and "event projections are the architecture we use. Also, just don't use final."

For `span_analytics`, this replaces the 2026-10-12 accepted-noise decision above (the rare double count from a re-run job). The stock span widgets read it with no `FINAL` and no `LIMIT 1 BY` (a read-time dedup exceeds 1 GB at 30 days), so a duplicate row would reach the widgets directly.

- `SpanAnalyticsStore.bulkAppend` (the live map path and the replay path both call it) keeps the first row per `(TenantId, TraceId, SpanId)` within the batch. One dispatch carries up to 256 same-lane events and a replay chunk 5000, so a re-sent span and its original can share a batch and both miss the lookup.
- The remaining rows are sorted by StartTime and sliced by 256. Each slice makes one `existingSpanKeys` point lookup on `span_analytics` bounded by `StartTime` from the slice minimum minus 7 days to the slice maximum plus 7 days, skips the spans found and inserts the rest in one insert. The bound keeps the lookup to a few weekly partitions. Measured on ClickHouse 26.8.36.3 (compatibility 25.10), 85M spans over 60 days, replay chunks of 5000 in 256-span slices: per-slice p95 127 to 160 ms with the 7-day margin, 47 ms with the slice bound alone.
- The lookup almost never finds the span, and the primary key still opens one granule in each part of the bound for a key the part does not hold. A `bloom_filter` skip index on `SpanId` (goose 00153), reached through a plain `SpanId IN` beside the tuple match, drops those granules. Its false positive rate is 0.0001: a granule is kept when any id of the slice might be in it, so at 0.01 a full 256-span slice would keep most granules.
- First write wins. `stored_spans` keeps the latest copy under `FINAL`; `span_analytics` keeps the first.
- A crash re-delivery of the same event carries the same StartTime, so it finds its own earlier row.
- The replay path runs the same check, so replay fills missing spans only. It is not free: replay pauses and drains the spanAnalytics lane per batch, so each 5000-span chunk lengthens each pause by about 20 slices × about 150 ms ≈ 3 s. The live-path cost (one ClickHouse read per dispatch before the insert) is unmeasured; replay slice p95 was 127 to 160 ms.

Residuals, accepted:

- Lagging replica: a copy not yet visible to the lookup (a lagging replica, an async insert not yet flushed) is written again. A lookup that errors fails the batch, so the queue retries it.
- Redelivered job alongside the first run: delivery is at-least-once, so a job can run while its first run is still in flight; both can miss the lookup and both insert.
- StartTime moved more than 7 days: a re-sent span outside the lookup bound is not found and is counted twice. This is the same gap main had: `FINAL` only collapsed copies inside one weekly partition (`toYearWeek(StartTime)`).
- Backstop: within one weekly partition, `span_analytics` (`ReplacingMergeTree(ProjectedAt)`) merges residual duplicates and keeps the later copy. Parts merge only inside a partition, so the backstop does not reach across weeks.

Replay consequence: because the replay path also goes through first-write-wins, a `spanAnalytics` replay only fills spans that are missing. It cannot correct a stored span, so a wrong stored row stays until it is deleted by an operator step.

Consequence: `stored_spans` keeps the latest copy (read with `FINAL`) and `span_analytics` keeps the first. A re-sent span with a different cost can therefore differ between the stock widgets (span_analytics) and the trace view (stored_spans).
