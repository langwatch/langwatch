# ADR-260: A conversation-level online evaluation is judged once per end, from the conversations view

**Date:** 2026-12-18

**Status:** Proposed

**Builds on:** [ADR-235](235-online-evaluation-query.md) (the query, the level and the end rule),
[ADR-246](246-online-evaluation-microbatch.md) (the one-minute micro-batch and its page passes),
[ADR-245](245-online-evaluation-results.md) (the results read).

> One line: behind `release_online_evaluations_editor`, a conversation-level online evaluation
> reads `FROM conversations`, ends a conversation on the reserved `langwatch.conversation.ended`
> span attribute, on its "Also ends when" condition or after N quiet minutes, checks its WHERE and
> fills its variables with one page pass on the micro-batch, judges each end once (the judged
> mark is per evaluation, conversation and end trace), judges a resumed conversation again, and
> keeps the latest result. Sampling hashes the conversation id.

## Context

Before this decision a conversation-level monitor ran as a `thread` monitor: each trace of the
conversation re-sent one delayed command keyed by the thread, the delay was the idle timeout,
and when it ran the monitor's preconditions were checked on the last trace. Nothing read the
reserved end attribute, a customer who came back after the wait was judged again with no rule
about which result counts, the sample hashed the trace id so one conversation could fall in and
out of it, and the query fields ADR-235 stores (`FROM traces` statement, end rule) were never
read at runtime. Plan row 5.1 asks for the `conversations` view, the three ways a conversation
ends, a durable judged mark, judging again on resume with the latest result kept, and sampling by
conversation id. Ruling 2 of the plan: a resumed conversation is judged again, the latest result
is kept, and the judged mark is per (monitor, conversation, end trace). langwatch/langwatch#10502
ruled that online evaluations read what they need at match time and add no trace columns.

## Decision

1. **The view.** Analytics publishes a `conversations` LangWatchQL view: one row per
   conversation, grouped from `trace_analytics` at read time (no new table, no trace column).
   Its `TraceId` is the conversation's latest trace, so every pass keys its rows as it does on
   `traces`. A page pass may also name conversation ids, which reach the scan below the GROUP BY.
2. **The statement.** At conversation level the query reads `FROM conversations` and must output
   `TraceId` and `ConversationId` (`query_view_unsupported`, `query_trace_id_missing`,
   `query_conversation_id_missing`). Trace and batch levels keep reading `FROM traces`. A stored
   conversation-level query that does not read the view judges nothing until saved again.
3. **Three ends, all level settings.** The end rule stays out of WHERE (plan query report 3).
   - **Reserved attribute or "Also ends when".** The trace trigger sends each settled trace of the
     conversation as an arrival. The micro-batch checks queued arrivals with one statement the
     runtime builds from the end rule, never from the query: `SELECT TraceId FROM traces WHERE
(TraceId IN (SELECT TraceId FROM spans WHERE SpanAttributes['langwatch.conversation.ended']
= 'true')) OR (<alsoEndsWhen>)`, the same spans subquery the editor's Conversation ended
     condition prints. A trace it returns ended its conversation.
   - **Quiet minutes.** Each trace sends a quiet end of its own, marked
     `conversation.stage = "ended"`, delayed by the quiet minutes under a job id of its trace. Only
     the conversation's latest trace still matches when its quiet end is checked (decision 4), so
     the conversation is judged once, the quiet minutes after its last trace. The thread command
     cannot carry this: each command sits in its own evaluation's queue group, so a newer trace's
     command is dropped as already dispatched and the thread command keeps its first trace.
   - With quiet minutes and an end on arrival both set, the trigger sends both commands; the
     arrival command is marked `conversation.stage = "arrival"` so a run without the flag drops it.
4. **The end check.** An end is queued on the micro-batch (slot `end:<traceId>`). The tick runs the
   stored statement as a page pass over the end traces and their conversations, inside a window
   that opens 7 days before the earliest end. A row comes back only while the end trace is still
   the conversation's latest trace, so an end that a newer trace overtook is stale and judges
   nothing: that newer trace brings its own end. An end with no row is checked again on the next
   tick, up to 3 ticks, since `trace_analytics` can trail the trigger. Each tick reads the view
   again rather than trusting what the trigger saw: before a merge, an older version of an earlier
   trace can read as the latest, and the next tick judges the end once it merges away.
5. **Judged mark.** The matched end is sent as a micro-batch match with the variables its row
   selected. Before it is judged, preparation claims the mark for (monitor, conversation, end
   trace): a Redis claim held 30 days by the run's evaluation id, so two ends of the same trace
   (the attribute, then the quiet minutes) judge once and a redelivery of the same run passes.
   The mark is durable through the run itself: when the claim is missing, preparation also looks
   for a finished run of the monitor on the end trace, and one with another evaluation id means
   it was judged.
6. **Resume.** A conversation that resumes after it ended has a new end trace, so it is judged
   again. Every run stays in `evaluation_runs` and its cost counts. The results read
   (ADR-245) counts, for a conversation-level evaluation, only the latest run of each
   conversation: runs, passes, scores and labels come from it, cost from every run.
7. **Sampling.** A conversation-level evaluation with a query samples by a hash of the monitor
   and the conversation id, so a conversation is in or out of the sample for every trace.
8. **Flag.** Everything above reads `release_online_evaluations_editor`. Off, or for a
   conversation-level monitor without a query, the thread path runs as before.

## Rationale / Trade-offs

Grouping at read time costs one GROUP BY per page pass, bounded by tenant, the conversation ids
and a window, against a table nothing else would have to write; a fold-maintained conversations
table would add a projection, storage and a backfill for a read that happens once per ended
conversation. Reusing the micro-batch gives the end check its batching, rate limit, retries and
revision pinning; the price is up to a minute's delay, small next to the quiet minutes most
evaluations wait anyway. Keeping the end rule out of the statement keeps ADR-084 whole: the
runtime never rewrites the query, it builds one fixed statement from stored settings. The judged
mark uses the run as its durable record rather than a new table: the Redis claim covers the
seconds before the run lands, the run covers everything after.

## Consequences

- A conversation's traces more than 7 days before its end are left out of the view's counts in
  the end check; `llm_readable_thread` and `conversation` read the conversation on their own.
- The end check adds one ClickHouse statement per tick per monitor with queued arrivals, and one
  page pass per tick per monitor with queued ends.
- A rollback leaves queued conversation entries to expire. A release before this one reads a
  marked arrival as a per-trace run of a thread monitor: such monitors exist only behind the flag.
- Batch level (plan row 5.2) still runs nothing; it reads `FROM traces`.
- `trace_analytics` gets a bloom filter skip index on `ConversationId` (ClickHouse migration
  00146), so the end check prunes granules by conversation. It is not materialised: new parts and
  merges build it, and the end check reads only the last 7 days.

## References

- Specs: `modules/evaluation/specs/online-evaluation-conversation-level.feature`,
  `modules/monitor/specs/monitor-query.feature`, `specs/lwql/conversations-view.feature`
- Plan row 5.1 of the online evaluations plan, rulings 1 and 2
