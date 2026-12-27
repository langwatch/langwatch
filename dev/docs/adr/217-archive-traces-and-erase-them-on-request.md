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
   In a personal project, archiving, restoring or erasing chosen traces also asks for its owner's
   `traces:view`, with overseer access on or off. A request by person does not (ADR-272).
   Every member administers their own personal workspace, so the Data deletion page, its history and
   a search by person need `traces:delete` on a shared project. A personal workspace is listed only
   when it holds the person's traces.
3. **The marker is a read model, the fact is an event.** Archive, restore and an erasure request
   are events on trace's own pipelines. A trace-owned ClickHouse table `trace_removals`, keyed by
   `(TenantId, TraceId, State)` and versioned by `UpdatedAt`, holds each trace's latest archive,
   restore and deletion. `deleted` is final: every read takes it first, so a restore handled after a
   deletion changes nothing. An archive and a restore are ordered by the time the admin acted, so
   Undo works before the archive reached storage. The erasure request's status and timeline are
   folded into a trace-owned Postgres row.
   Selected traces are marked in the same commit as their request. A person's traces are marked by
   the worker, page by page, in one lane per project. A page that fails is tried again, then the
   request reads Failed and Retry goes on from that page. The status reads Marked for deletion until
   every page of every project is marked, although the first pages are erased meanwhile.
   All of a request's commands run in one queue lane. Its row skips an event accepted before the last
   one it folded, so two owners that finished at the same moment would otherwise lose one's progress.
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
   SQL views over a trace id leave removed traces out. A view names its traces by the columns it
   declares, and one that holds spend, or a session over several traces, keeps the row without the
   removed ids. The `simulations` view leaves a run out as soon as one of its traces is removed,
   because its columns hold text that no single trace answers for. Reads of log content carry the
   anti-join themselves, on `CorrelationTraceId` and `WireTraceId` of `log_records`; a log that names
   no trace stays. While the store of held-back charts is unreadable, a cached chart is served for at
   most 10 seconds. A view reads `trace_removals` only once its reader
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
   `governance_kpis` rows stay untouched: they hold spend and no content, and the view blanks the id.
   The PII outcome table holds a day, an organization, an outcome and a count, so it has nothing to
   erase. Evaluations reported over OpenTelemetry are ordinary runs carrying the trace id.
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
backdate its occurred time. Before it erases anything it records the runs it found, with the ids of
the verdict events on them, on its own erasure aggregate (`lw.experiment.trace_runs_found`). That event exists because a run without an
experiment has no row: once its events naming the traces are gone, nothing else tells a retry which
run to rebuild, and because a verdict names no trace: once it is gone from one replica, nothing
else tells a retry to leave it out of a rebuild that reads another. It holds run and event ids only,
never a trace id or content, and expires with the project's
experiment retention; the erased and failed facts beside it never expire. It erases the
verdicts first and the events naming the traces after them. A retry finds the runs in the event
log until those events are gone, and by that record afterwards, so a run is still rebuilt when an
attempt stopped between the erase and the rebuild.

Coding Agent and Scenario find their sessions and runs in both places, their rows and the event
log. An event can be stored just before the deletion and its projection refused after it (§9.15):
the event log then holds the content and no row names the trace. Each records what it found on its
own erasure aggregate before it erases (`lw.coding_agent.trace_sessions_found`,
`lw.scenario.trace_runs_found`), for the same reason as experiment, and starts at the same floor.
That record expires with the project's retention, for traces and for scenarios; their erased and
failed facts never do.
Scenario reads for `traceId` and for the `traceIds` list of a snapshot or a finished run.
Annotation finds by the event log alone (§9.11). Automation, Data Retention, Governance and Instant
Eval keep rows by trace ID and store no event that holds a trace's content.

13. **The rebuild runs in the aggregate's own queue slot.** After the erase the owner calls
    `OwnEventStore.rebuild`. Eventing queues one refold job per unkeyed fold under the aggregate's
    group key, so no live event folds at the same time. The job deletes the fold row and its Redis
    cache entry, folds again from the events left and writes the row, or leaves it deleted when none
    are left. Deleting first means no older row version keeps erased content until a merge. The
    call returns once the jobs ran, and only then does the owner record "erased". The fold's store
    needs `delete`; without it a rebuild with no events left is refused by name. A refold runs no
    projection subscriber. Waiting for the next live event instead was rejected: a finished session
    gets none, so its totals would stay wrong.

14. **Gateway keeps the spend and drops the person.** Gateway keeps its spend rows and their amounts,
    because billing and budgets never go down. It clears the end user ID, labels and metadata on
    them and deletes the events of those requests. It never rebuilds a spend row after an erase,
    because the events can expire before the row. The spend row keeps the trace ID: it names a
    trace that no longer exists, and a retry finds the rows by it. A voice call still open at the
    erasure keeps its end user on its session row until it closes, only to debit that person's budget.
    The spend it confirms after the erasure names no end user, labels or metadata, and the hourly
    sweep remains as a second check.
15. **Data that arrives after a deletion.** Gateway, evaluation and log ask trace which traces are
    deleted forever (`findErasedTraceIds`) before they record and again before they store. Late spend
    keeps its amounts and drops the end user, labels and metadata. Late evaluations and log records
    are not kept. A process may believe for 30 seconds that a project has no erasure, so owners start
    60 seconds after the mark and erase what was stored in between. A failed lookup admits the data,
    as it does for late spans.
    Trace asks again before its worker writes a queued event, fold or span row, because a job
    accepted before the mark can run, or be retried, hours after the erasure. The check drops the
    erased traces' records. Here a failed lookup fails the write, and the queue retries it. A write
    that took 30 seconds or more may land after the delete, so it is checked again once it is stored
    and the erased traces' rows are deleted. That check and delete are tried three times before the
    write itself is retried. A write whose trace is erased also counts the rows the trace still has
    and deletes them before it succeeds, because an earlier attempt may have stored them and then
    failed, or its worker may have stopped, before the check. A trace found not erased is believed for
    30 seconds too, so its event, spans and folds share one lookup. Only trace's own writes and the
    ingest door use that memory: another module's question goes to the store each time once the
    project has an erasure. Trace's erase of the rows and of the media waits until every trace of the
    chunk has been marked for 70 seconds, since another job writes the marks and may be late. A
    `deleted` row's `UpdatedAt` is therefore the time it was written. After 70 seconds the 30 of
    memory and the 30 of an unchecked write are over, with 10 to spare for the row's own insert. The
    erase first runs 90 seconds after the request marks the traces, and is retried until then.
    When a write of 30 seconds or more turns out to be of an erased trace, the fold state it cached in
    Redis is dropped with its row. A later write of an erased trace drops the cached state too. Any
    other cached state of an erased trace expires after 5 minutes by default. Counts and deletes take
    at most 1,000 traces per pass, the most one event-log erase names.
    ClickHouse answers a single trace summary's insert before it flushes the row, 200 ms later by
    default. Waiting for the flush took one local insert from 3 to 70 ms, so ingest does not wait. The
    erase after a slow write waits 2 seconds for the row instead.
    Every other owner starts 60 seconds after the request marks the traces. They do not wait for the
    mark's age as trace does, so a mark written more than 30 seconds late can leave a row of theirs;
    `everyTrace` in §9.19 erases it. Annotation, Coding
    Agent, Experiment and Scenario check their events when a queued job picks them up, before they
    store or project them: eventing's `withEventAdmission` hands a pipeline's events to one check, and
    `admitEventsOfKeptTraces` is that check for events that name their traces. Annotation checks only
    its annotations' own facts, whose created and updated ones carry the comment and the expected
    output. A failed lookup fails the job, and the queue retries it. A state projection rebuilt from
    the log leaves out the refused events too, because no erasure refolds it. Governance checks before
    it pushes. Instant Eval checks before it keeps a judgment or a result and asks a failed lookup
    again after 0.2 and 1 second. If the lookup still fails, a result is not kept and the failure is
    logged: the verdict was already delivered. Automation and Data Retention need only the delay,
    because no queued job of theirs stores content of a trace. An experiment verdict and some
    scenario events name no trace, so one that arrives later than the delay is not recognised.
16. **A budget per end user keeps the end user ID.** Three things hold it. The running total
    (`gateway_budget_scope_totals`) holds the ID, amounts, token and request counts and the period.
    The list of requests charged to the budget (`gateway_budget_ledger_events`) holds the ID with each
    request's ID, model, provider, virtual key, status, token counts, amount, duration and time. The
    budget's alerts hold the ID, the limit, the amount spent and the top model. None of them holds a
    trace ID, trace content, names or metadata. A queued debit holds the ID for 24 hours once sent and
    30 days once discarded. One that failed for good keeps it until someone delivers or discards it.
    The deletion record, its downloads, the Data deletion page and the public docs say so.

    They stay because the ID is part of the key that finds and sums the budget, and the total covers
    all of the person's traces, not only the erased ones. The later change stores a keyed hash of the
    ID instead. It has to find the person's budget from an incoming request, which carries the plain
    ID, and to move the totals, requests and alerts stored under the plain ID without losing a debit.

17. **Webhook is an owner too.** It clears the end user, labels and metadata from the deliveries it
    keeps of the erased traces (request state, queued and sent batches, receivers' stored answers) and
    deletes the delivery events. A delivery not sent yet still goes out with its amounts, without the
    person. The process store has two rewrite methods for this, because a module may not write
    eventing's tables. A delivery being sent makes the owner retry, and the events go last so a retry
    still finds the requests. A budget alert's delivery holds an end user ID and no trace ID, so it is
    not cleared. Webhook also asks trace before it keeps a delivery, so one that was still queued at the
    erasure is sent without the person, and its stored state, queued rows and events are cleared then. Governance clears the person from the OCSF pushes it
    keeps of the erased traces, and writes no OCSF event of a trace already deleted.
18. **Simulation runs and coding-agent sessions follow their traces.** One is hidden when every trace
    it names is archived or deleted. One that names no trace is never hidden. When only some of its
    traces are removed, it stays listed without their turns, and text that cannot be tied to one
    trace, such as a title, a verdict's reasoning or a call recording, is not shown. The filter is
    applied when reading: stored rows do not change, so restoring an archived trace brings everything
    back. A deletion is final. Usage, cost and pull-request totals ignore removals. A pull-request cost
    row keeps the session's numbers and loses its title. A session row stores at most 50 trace IDs;
    beyond that, `coding_agent_trace_sessions` decides whether any trace is left.
19. **A finished erasure can be checked and repeated.** Rows stored after an erasure finished, before
    these checks existed or in the cases above, stay in storage: they are hidden, not erased. Two
    staff functions find them, and both are audited. `platform.erasure_leftovers` counts them for
    every organization and changes nothing. `traces.repeat_erasures` counts them for one organization
    and, only with `start`, files a new request for the traces that still have rows. The new request
    runs every owner again, shows on the Data deletion page and sends the person who asked first one
    email, which is not sent again if it fails. Its ID is made from the finished request and the
    traces, so two people who start the same repeat file one request.
    The count reads trace's own tables and events. `everyTrace` repeats all traces of the finished
    requests, for rows only another owner holds. Running and failed requests are left out: a failed
    one has Retry. A call checks at most 5,000 traces and returns a cursor for the next.
20. **A ClickHouse delete is sent once and waited for across deliveries.** It rewrites every part it
    touches, which can take longer than the client's request timeout. An owner sends its statement
    with `mutations_sync = 0` and a mark in its text, a hash of the tenant, table and condition, and
    reads `system.mutations` until it is done on every replica (`trackedMutations.ts`). One still
    running after 10 seconds puts the job back in the queue as a planned wait, which spends no
    delivery. The next one finds the statement by its mark, on any worker, and sends no other. A
    delete that is done, or that was found running, is sent again only when rows it names were stored
    since. A server too slow to say so counts as none for 24 hours from when the delete was sent:
    sending again would end in the same question, and point 9 keeps late spans out. After that the
    delete is sent again. ClickHouse keeps the last 100 finished mutations of a table, so an owner
    that deletes for more aggregates than that can send some deletes again, which find no rows, and
    rebuild those aggregates twice. Evaluation stores a late run first and erases it after: that
    delete is always sent and not waited for (`sendMutations`), because an earlier one does not
    cover the run and the replica asked may not hold it yet. One the server reports as failing, or
    that ran for 24 hours, is an error and spends deliveries. On a replicated server the replicas are asked together by
    `CLICKHOUSE_CLUSTER`; without it, or when the server does not know that name, only the answering
    replica is asked, and the unknown name is logged as a warning. A managed server is asked alone
    too, because its app user may not query other replicas: the delete is in ClickHouse Keeper by
    then, so the other replicas finish it. Asked alone, a rebuild could still read the erased events
    from a replica that is behind. So the rebuild is told which traces and events were erased and folds
    none of them, whatever its read returns, and it reads with `apply_mutations_on_fly`, which also
    leaves out what another chunk's delete in that replica's queue names.

    Two gaps are left when a replica is asked alone. A rebuild for another request or chunk of the
    same run knows only its own traces, so a read from a replica that has not heard of the first
    delete folds those again. And a new event of an aggregate that lost its fold row folds the
    history from the log without the list or the setting, so a read from a replica that is behind
    brings erased events back. That second read is the ordinary one of every pipeline, so it does not
    apply unfinished deletes. Naming the cluster closes both gaps, and a repeat with `everyTrace`
    (point 19) erases what came back.

    A rebuild deletes an aggregate's old row and stores a new one under the same key, so the check for
    rows stored since would delete the new one. Its delete carries the id of the marked event instead
    and is sent once for it (`mutateOnce`). The rebuild waits for that delete, and the owner's job waits
    with it: for up to three minutes in its worker while no rebuild finishes, and from then on in the
    queue. The rebuild's job keeps its place in its aggregate's queue group while it waits or retries,
    and when its worker dies, so live events of that aggregate fold after the rebuild and never onto
    the old row.

21. **A failure is emailed and alerted.** The person who filed the request gets one email per try,
    for its first failure, asking them to press Retry. `trace_erasure_failures_total`, by owner,
    and one error line per failure are for the operator's own alerts, and are written even when the
    email cannot be sent. A Retry marks the traces again with the start date they were first marked
    with, so the owners still search from there.

    Two more are for the failed ones. `platform.failed_erasures` lists them per organization, with the
    projects, the modules that gave up and how many parts, and no trace ID, person or error text.
    `traces.retry_erasure` does for one request what Retry does on the Data deletion page, as the
    operator who approved the call.

## Consequences

Every fenced read pays one small anti-join over `trace_removals` for its tenants. Analytics for a
project holding removed traces reads the slim tables instead of the rollups, which is slower but
exact. For §9 each process probes a project that ingests once per 30 seconds while it holds no
'deleted' row, and remembers it once it holds one; only such a project then pays one primary-key
lookup over `(TenantId, TraceId)` per batch of up to 100 spans, which leaves out the traces it found
not erased in the last 30 seconds. The worker's own writes ask the same way, and the ingest door,
the trace pipeline and the collector evaluations pipeline each keep an answer of their own. A trace
found erased is not remembered, so each late write of one costs a lookup, a count of each of the six
trace tables and of the event log and its id index for both kinds of event, and a delete only when a
count finds rows. A lookup that fails admits the spans, which stay hidden by the fence, so ClickHouse never gates ingest. A
trace erased under 30 seconds ago can still take a span on a process that probed just before; owners
start 60 seconds after the mark and trace itself after 90, so they erase it too. A trace's
`trace_removals` row outlives an erasure so late-arriving spans of that trace stay hidden. LangWatch SQL may list removed traces for up to 5 minutes after a release first grants its
reader `trace_removals`. Once a trace is deleted forever, a grouped or filtered cost chart no longer
counts its cost, so it sums lower than the ungrouped total, which the rollup keeps.

A rebuild folds the events the log still holds, so an aggregate whose older events passed retention
keeps totals for the newer ones only. Its row is missing for the moment between delete and write.

Each marked chunk reads the payloads of the project's experiment run and coding-agent session events
once and of its simulation run events twice, from the chunk's floor on. A chunk marked without a floor reads them from the project's first one.

A project's removals are never pruned. A TTL could bring an archived trace back when its retention is
extended or a late span arrives, and a `deleted` row has to outlive the trace. A row holds ids and
times only, about 17 bytes on disk. Measured over 2 million traces on a busy 12-core server, the
anti-join added about 0.2 seconds to a read with 1,000 removed traces, 0.4 seconds and 37 MB with
100,000, and 2 to 3 seconds and 290 MB with 1 million. A project that removes a million traces needs
the removed ids kept beside the trace rows, which is a later change.

## References

- Spec: `modules/trace/specs/trace-removal.feature`
- ADR-177 (authorized reads), ARCHITECTURE §9.1 (purge and erase are commanded by the owners)
