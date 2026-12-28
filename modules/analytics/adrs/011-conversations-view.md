# ADR-011: The conversations view groups trace_analytics by conversation, and a page names the conversations it reads

**Date:** 2026-12-18

**Status:** Accepted.

## Context

An online evaluation at conversation level judges a whole conversation when it ends. Its
statement reads one row per conversation, and it runs as a page pass whose rows are keyed by
`TraceId`, like every pass. There was no view with one row per conversation: `trace_metrics` holds
one row per trace, and grouping it in the statement would run the GROUP BY over a page wrapper
that filters only after it.

Adding a conversation table or a column to the trace tables was ruled out. `trace_analytics`, the
table under `trace_metrics`, already carries `ConversationId`, `OccurredAt` and the dimensions.

## Decision

1. **A grouped view over trace_analytics.** `conversations` groups `trace_analytics` by
   `(TenantId, ConversationId)` and leaves out traces whose conversation id is NULL or empty. Its
   `TraceId` is the latest trace by `(OccurredAt, TraceId)`, so a pass keys the conversation by the
   trace that ended it. A row comes back for an end trace only while that trace is still the
   latest: once the conversation resumed, the old end returns nothing.
2. **Every measure reads raw versions and holds however many there are.** The source is a
   `ReplacingMergeTree(UpdatedAt)` read without FINAL, so a trace may be several rows. The view
   offers only aggregates that give the same answer over duplicates: `min`, `max`, `uniqExact`,
   distinct array unions and `argMax` by time (with `UpdatedAt` last, for the dimensions of the
   newest version). Cost and token sums are left out: a sum over versions counts a trace once per
   version. A trace whose `OccurredAt` moved earlier in a later version keeps its older row until
   a merge, which can shift `LastTraceAt` or the latest trace until then.
3. **Rendered like a rollup.** The entry declares `dedup.aggregating`, so it renders as a GROUP BY
   with no FINAL, and `floorColumn: LastTraceAt`, so its floored twin bounds
   `trace_analytics.OccurredAt` in PREWHERE before the grouping. The floor is a cut, not a
   dedup: under a lower bound only the traces from it on count, so `TraceCount` and
   `FirstTraceAt` describe the conversation since then. Only the lower bound reaches
   `trace_analytics`; an upper bound filters the grouped `LastTraceAt`, so a conversation with a
   trace after it is left out rather than counted up to it. Grouping on the trace id is not cut by a trace-ids
   twin (ADR-006), which would group only the cut traces.
4. **A page may name its conversations.** `LangWatchQLPass` page and
   `LangWatchQLTextHydrationInput` take optional `conversationIds`. The page wrapper then also
   requires `q.ConversationId IN ({lwql_hydration_conversation_ids:Array(String)})`. ConversationId
   is the view's grouping key, so ClickHouse moves the predicate below the GROUP BY to the
   `trace_analytics` read. A statement given conversations that does not output ConversationId is
   refused with `lwql_pass_column_missing` before anything runs. `traceIds` stays required and
   unchanged.
5. **Pass windows floor.** A pass window is scoped as
   `LastTraceAt >= fromUnixTimestamp64Milli(toInt64(<ms>))`; `toInt64` joins the functions a
   lower bound may use, so that bound reaches the floored twin of every view a windowed pass reads.
6. **Origin of the latest trace (2026-12-23).** `Origin` is the latest trace's, by `argMax` like the
   other dimensions, and empty while the trace has none. An online evaluation filters on it to keep
   conversations of the live application. A subquery over `traces` was ruled out: a page pass does
   not cut a subquery beside a grouped view, so it would read every trace of the project.

## Consequences

- A page pass over one conversation reads `trace_analytics` from the window start, filters it by
  conversation at the read and groups only that conversation's rows. `ConversationId` is not in the
  sort key; ClickHouse migration 00146 adds the bloom filter skip index `idx_conversation_id`, so
  the page pass skips the granules that hold no named conversation. The index is not materialised:
  parts written before it read in full until a merge rewrites them.
- `conversations` and `conversations__floor` are new grants; the reconciler creates them on upgrade
  through `analytics:reprovision-lwql-conversations-view`.
