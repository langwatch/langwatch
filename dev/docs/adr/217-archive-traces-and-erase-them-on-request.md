# ADR-217: Archive traces, and erase them on a GDPR request

**Date:** 2026-12-02

**Status:** Accepted

## Context

Customers want traces out of a project for two reasons. Test runs clutter the traces table, and a
person who withdraws consent asks for everything about them to be erased. Nothing removed a trace
before: `traces:view/create/update/share` existed and no action deleted one.

Traces live in several trace-owned ClickHouse tables (`trace_summaries`, `stored_spans`,
`span_analytics`, `trace_analytics`, `trace_evaluation_analytics`), in the event log, and in rows
other modules own (evaluation runs, annotations). Customer reads reach them through the authorized
read fence (`{{tenantScope:<column>}}`, ADR-177), the analytics rollups, and LangWatchQL views.

## Decision

1. **Two modes.** Archive hides a trace from every read at once and leaves its rows to the project's
   normal retention; an admin restores it until then. Delete forever (GDPR) hides the traces at once
   and files an erasure request; a background job erases their rows within a few hours.
2. **One permission.** `traces:delete`, appended after every existing permission so no bitset index
   moves (`APPENDED_RESOURCE_ACTIONS` in the registry), held by the Admin role by default.
   No API key or CLI login can be given it, and no REST route removes traces: only a person signed
   in to the screens does.
3. **The marker is a read model, the fact is an event.** Archive, restore and an erasure request
   are events on trace's own pipelines. A trace-owned ClickHouse table `trace_removals`, keyed by
   `(TenantId, TraceId)` and versioned by `UpdatedAt`, holds each trace's latest removal state. The
   erasure request's status and timeline are folded into a trace-owned Postgres row.
4. **Hidden at the read side.** The fence's expansion of a trace-bearing marker (`OccurredAt`,
   `StartTime`, `ScheduledAt`) adds an anti-join on `trace_removals` for the fence's tenants, so
   every converted read honours removals without each repository knowing. Rollup tables carry no
   trace id, so analytics does not answer from a rollup for a project holding removed traces,
   except a series made only of cost and token sums: it reads the rollup and keeps removed traces'
   cost, like the spend totals. Grouped or filtered, such a chart reads the per-trace tables through
   `{{tenantScopeKeepingArchivedTraces:<column>}}`, which leaves out only deleted traces; the
   reader refuses it on a statement that outputs more than sums by a chart's dimensions, each made
   only of the columns and attribute keys a chart groups by. Known limit: the check reads names, so it
   does not look inside the analytics builders' packed rows (`__latest`, `bucket`) or at which event
   attribute a lambda returns; our own builders write those, never a caller. LangWatch
   SQL views over a trace id leave removed traces out; spend views keep every row and blank the
   trace id. A view reads `trace_removals` only once its reader
   holds SELECT on it; until then it keeps its old body, and the next pass (the same sql-mode run,
   the 5-minute reconvergence, a private server's next deploy) replaces it. Provisioning alters the
   reader and its profile in place and replaces its grants in one `GRANT ... WITH REPLACE OPTION`.
5. **Owners erase their own rows** (ARCHITECTURE §9.1). Trace erases its tables and its aggregates'
   events (through eventing's event-log erasure, which keeps the erasure record's events); evaluation
   and annotation react to trace's marked-for-erasure event and erase their own rows. Each owner's
   completion is a fact the request folds, so status reads Marked for deletion, Erasing, Done.
   An owner that runs out of its 13 deliveries records a failed fact instead, and the request
   reads Failed naming the owner; Retry marks the failed chunks again for the failed owners only.
   Evaluation also removes the offloaded inputs objects only those traces' runs name; an object
   another trace's run names is the same bytes and stays. Instant Eval's run events stay: they
   hold counts, a page cursor (a trace id) and the run's own statement, no trace content.
6. **What the record keeps.** The user ID as typed, the projects, the trace count, who asked, when,
   the optional reference and each status change. No trace content. Archives go to the audit log
   only; the request history lists GDPR requests only.
7. **Billing is untouched.** Traces were billed at ingest; neither mode lowers billed events.
8. **No blocklist.** Traces that arrive later with an erased user ID are kept; the request can be
   run again.
9. **Late spans of an erased trace are dropped at ingest.** The ingestion door asks `trace_removals`
   which of a batch's trace ids hold a 'deleted' row and declines their spans before the dedup
   claim, the media upload and the span event, so nothing of an erased trace is stored again. An
   archived trace keeps ingesting and stays hidden. A dropped span raises no span event, so it is
   not billed: billing it would store its content in the event log. The trace itself was billed
   when it first arrived.
10. **A voice session keeps its billing, never its content.** Gateway turns every realtime
    session of an erased trace into a tombstone, whatever its status: it keeps the ids, the vendor
    conversation id, the credential, status, timings and usage, drops the trace link and the
    vendor's payload, and is marked erasure-pending. A resent webhook still finds it and stays a
    no-op, and a late report still confirms the spend against the project, with no span. An open
    session keeps its end user for the per-end-user budget debit; the close, release or expiry
    that settles it drops it. A worker sweep (hourly) deletes every tombstone 30 days after its
    close, or its mint when it never closed, whatever its status: the late-report window, and a
    session still open by then is dead. Usage reports stay: they are the spend. Gateway records
    erased once the content is gone.
11. **Owners erase their own events through eventing.** A pipeline's own event store erases its own
    aggregates' events (`OwnEventStore.erase`, through the event-log erasure), so a module with no
    ClickHouse of its own never reaches the event log directly. Annotation erases the created,
    updated and deleted events of the erased traces' annotations, which carry the comment and the
    expected output. It finds them by the trace id in their payload, never by its rows: deleting an
    annotation deletes its row, and its events stay.
12. **An aggregate that outlives the trace loses only that trace's events, then is folded again.** A
    coding-agent session or an experiment run spans many traces. Its owner calls `OwnEventStore.erase`
    with `traceIdPath` and `traceIds`, which deletes only the events whose payload names an erased
    trace (`traceId` for session span and log facts, and for a run's target results and trace
    metrics). An evaluator result names no trace but holds the result's output in its inputs, so
    experiment finds it by run, row and target and erases it by `eventIds`. A comparison is judged
    under its own target over the row's outputs, so one on an erased result's row goes too. The id
    index keeps its rows: it holds no payload and its time bounds stay a superset.

A run recorded without an experiment stores no result rows, so experiment finds the runs in the
event log too (`OwnEventStore.findAggregateIdsOfTraces`). It reads the payloads of the tenant's
`experiment_run` events, once per marked chunk and only in the background job. The read skips
events received before the chunk's own floor (`tracesFromMs` on `traces_marked`, a week before the
traces were first seen). The floor is on the time we received the event, because a caller can
backdate its occurred time. Before it erases anything it records the runs it found on its own
erasure aggregate (`lw.experiment.trace_runs_found`). That event exists because a run without an
experiment has no row: once its events naming the traces are gone, nothing else tells a retry which
run to rebuild. It holds run ids only, never a trace id or content, and expires with the project's
experiment retention; the erased and failed facts beside it never expire. It erases the
verdicts first and the events naming the traces after them. A retry finds the runs in the event
log until those events are gone, and by that record afterwards, so a run is still rebuilt when an
attempt stopped between the erase and the rebuild. 13. **The rebuild runs in the aggregate's own queue slot.** After the erase the owner calls
`OwnEventStore.rebuild`. Eventing queues one refold job per unkeyed fold under the aggregate's
group key, so no live event folds at the same time. The job deletes the fold row and its Redis
cache entry, folds again from the events left and writes the row, or leaves it deleted when none
are left. Deleting first means no older row version keeps erased content until a merge. The
call returns once the jobs ran, and only then does the owner record "erased". The fold's store
needs `delete`; without it a rebuild with no events left is refused by name. A refold runs no
projection subscriber. Waiting for the next live event instead was rejected: a finished session
gets none, so its totals would stay wrong.

## Consequences

Every fenced read pays one small anti-join over `trace_removals` for its tenants. Analytics for a
project holding removed traces reads the slim tables instead of the rollups, which is slower but
exact. For §9 each process probes a project that ingests once per 30 seconds while it holds no
'deleted' row, and remembers it once it holds one; only such a project then pays one primary-key
lookup over `(TenantId, TraceId)` per batch of up to 100 spans. A lookup
that fails admits the spans, which stay hidden by the fence, so ClickHouse never gates ingest. A
trace erased under 30 seconds ago can still take a span on a process that probed just before. A
trace's `trace_removals` row outlives an erasure so late-arriving spans of that trace stay
hidden. LangWatch SQL may list removed traces for up to 5 minutes after a release first grants its
reader `trace_removals`. Once a trace is deleted forever, a grouped or filtered cost chart no longer
counts its cost, so it sums lower than the ungrouped total, which the rollup keeps.

A rebuild folds the events the log still holds, so an aggregate whose older events passed retention
keeps totals for the newer ones only. Its row is missing for the moment between delete and write.

Each marked chunk reads the payloads of the project's experiment run events once, from the chunk's
floor on. A chunk marked without a floor reads them from the project's first one.

## References

- Spec: `modules/trace/specs/trace-removal.feature`
- ADR-177 (authorized reads), ARCHITECTURE §9.1 (purge and erase are commanded by the owners)
