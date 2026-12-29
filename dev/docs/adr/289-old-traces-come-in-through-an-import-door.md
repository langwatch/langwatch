# ADR-289: Old traces come in through an import door

**Date:** 2026-12-26

**Status:** Accepted

> One line: a self-hosted install that kept its traces in Elasticsearch brings them along with `cmd/esimport`, which sends whole traces to `POST /api/trace-import`. The door is off by default, always closed on Cloud, and marks every span it takes, so nothing reacts to an old trace as news.

## Context

- Versions 1 and 2 stored traces in Elasticsearch. Version 3 stores them in ClickHouse. The tool that copied them wrote its events straight into ClickHouse, was removed, and no longer fits the tables.
- The normal doors refuse a span older than 31 days, and record an evaluation without the time and evaluator type it had.
- A trace counts towards the plan in the month it arrives. A few years of history would fill a month at once, and the rest would be refused.
- An alert, an automation or an online evaluation has nothing to do on a trace of last year.

## Decision

1. **A door of its own.** `POST /api/trace-import` takes up to 200 whole traces: spans, metadata, evaluations and user events, each with its own ids and times, up to five years (1827 days) old. It answers per trace: `imported`, `rejected`, `failed` (send it again) or `over_limit`. `GET /api/trace-import` says how far back it reaches, how long the project keeps traces and how large a request may be. Both ask for `traces:create` on the project.
2. **Closed unless opened.** `LANGWATCH_TRACE_IMPORT_ENABLED=true` opens it on a self-hosted install. It is off by default, and Cloud refuses with `trace_import_disabled` whatever the setting says.
3. **The same pipeline, many traces at a time.** An imported span goes through `record_span` like any other, so redaction, cost and the data-privacy policies apply. A trace whose parts are all older than two days and of earlier months travels with up to 200 others in one `import_traces` command. The worker makes the events `record_span` makes, appends them to the event log in one insert, folds each trace in memory with the replay code, and writes each table once. Evaluation does the same for the results with its own `import` command and its own tables. Recording a trace span by span queued a job for each projection of each span and wrote each on its own, which took hours for a few hundred thousand traces.
4. **A mark only the door can write.** The span carries `langwatch.reserved.imported`. `record_span` first strips the whole `langwatch.reserved.` namespace from what a sender wrote, on the span, its resource and nested maps, and then writes the mark from a flag on its command. OTLP, the collector and the SDKs have no field that sets the flag. It is part of the command, so it is there after a queue retry and when the span's content was spooled, and part of the stored event, so a replay reads the same.
5. **Traces of earlier months do not count towards the plan.** An imported span that started before the UTC calendar month it arrives in writes no billable event and no trace for the month. An imported span of the current month counts and asks the plan like any other, so the door is no way around the limit. The door asks the plan when any span or user event of the trace is of the current month, and the meter judges each span: a trace that runs over the end of a month counts.
6. **The uncounted traces are logged.** Every request logs `projectId`, `uncountedTraces`, `countedTraces` and `refusedTraces` under `langwatch:trace:import`, so an operator can see what the plan's month leaves out.
7. **Nothing reacts to an imported trace.** Online evaluations, trace automations, graph alerts and the `trace_failed` fact skip a marked span, whatever its age. The door names an origin, `application` when the sender gives none, because a trace without one is announced again once its origin is resolved. One thing stays: the first trace of a project is noted when it is an imported one, because the project's pages open with it.
8. **An imported evaluation keeps its id, type, inputs and time**, and is recorded under the origin `backfill`. No alert, automation or bill follows that origin. That holds for evaluations of the current month too: the result was paid for where it ran.
9. **A trace the project would delete at once is refused.** The door rejects one older than the project's trace retention, and the command refuses to start.
10. **A span imported twice is recorded once.** The trace summary adds up the tokens and cost of every span event it gets, and a claim on a span or a trace lasts an hour at most. For an imported span, `record_span` asks the event log whether an earlier command recorded it, by its idempotency key, and records no second event. A retry of the same command has the time of the stored event and goes through, because its projections may still be waiting, but no event is appended a second time. The question is one read by primary key for each batch of a trace. Spans of the normal doors do not pay for it. The door asks the same about the evaluations of recent traces, which are reported one by one, and leaves out those that are there. The verdict an evaluation leaves on its trace has a key of its own, so a new evaluation of a trace whose spans are all known is still noted. For an evaluation that came in live, the log then holds the verdict twice, and the trace shows it once.
11. **What the event log holds decides how a trace is written.** Before it folds a batch, the worker reads which events the log has of its traces. A trace with none, or only with this command's own from an earlier attempt, is folded whole. One that another command wrote to is never added onto: each of its folds gets a job in the trace's own lane that reads the whole log of the trace and replaces the stored state. The job carries the events the command brought, so one a replica does not show yet is folded in, and the time of the first and last event of the trace, so the log is read from the first one and the stored row is found where it is filed. Rebuilds of live traffic get no such time and read what they always read. After the folds are written the worker asks the log again, so an event another command recorded meanwhile is folded in too. Recent traces always take the normal path, and so does the first trace of an empty project, because its pages wait for that event.
12. **A retry counts nothing twice.** A fold's row does not say which events it holds, so a batch that is added onto a row it already reached would count twice. That is why both ways of decision 11 write the whole state of a trace: a job delivered again, before or after a live span, ends with the same rows. Event ids come from the command, so an earlier attempt is recognised, and two commands never share one. Of two events under one key in one command, the first is kept. Every table except the hourly rollups replaces a row that is written again. The rollups add up, so they are written last, after all the others succeeded, and carry a token made from the command's id and the time it was sent, the same on each attempt even when a trace was erased in between, by which a replicated ClickHouse drops a repeated insert. Which events share an insert is settled before erased traces are taken out, so a retry never moves a row into an insert that was written. The lane of a command comes from the first trace or evaluation in it, so a batch sent twice waits for itself and then finds its events in the log.
13. **A command covers at most 50 weeks.** ClickHouse refuses an insert that touches more than 100 partitions, and most trace tables have one per week. A trace that covers more weeks by itself, or is too large for one queue job, goes span by span.
14. **An import keeps little in Redis.** The door claims a whole trace with one key, which is gone after half an hour, where one key a span took over 300 bytes a span for an hour. The key names the trace and a hash of the ids of its parts, so the same trace with other spans is sent on its own. While a request sends the trace, the key holds the name of that request, and no other request can free it. Afterwards the key says whether the spans and the evaluations were queued, so a second request sends only what is missing. When Redis loses it, decision 10 still holds. The worker drops the cached fold of a trace it imports and writes no new one, because hardly any old trace is read again soon. The door answers 503 with `Retry-After` while Redis uses more than 80% of its `maxmemory`, and the command waits. A Redis without a limit gives no such warning.

## The command

`cmd/esimport` reads Elasticsearch or OpenSearch, oldest trace first, and only searches. It turns the shapes versions 1 and 2 wrote into the door's one shape, so the door knows nothing about Elasticsearch. It writes a checkpoint before and after each page. A run that goes on from a checkpoint asks LangWatch which traces of the page on its way it holds in full, and sends the others. Decision 10 makes a second send harmless, so this only saves work.

The door answers when traces are queued, not when they are stored. The command therefore looks for the traces it sent and waits when more than 5,000 may still be on their way, so a slow worker does not fill Redis. It sends a batch up to 20 times while the door holds it back (decision 14), which is about ten minutes. It stops when the worker stores nothing for ten minutes. A trace that fails on every try stays in the checkpoint and is sent once more at the end, and again by the next run. While one is left the command ends with exit code 1. More than five failures in a row, over requests and pages, stop the import, because LangWatch is down then.

People remove Elasticsearch after the import, so no trace may be left out unseen. An answer of Elasticsearch that lacks a shard or timed out is asked again. At the end the command reads the ids in Elasticsearch once more and looks for each in LangWatch, instead of comparing counts, which other traces of the project could fill up. The ids that are missing, and the traces that were refused, are written to files. A check of an import that is not finished fails, whatever it found. The check compares trace ids only; `-skip-existing` compares the ids of spans and evaluations.

The checkpoint names both addresses, without credentials, so a trial against another install is not taken for this one. The command follows no redirect, which could take a key to another host.

Version 1 named an evaluation after its evaluator, the same id on every trace. LangWatch now keeps one evaluation per id in a project, so the command gives those an id made from the trace. Version 2 named an evaluation that was sent without an id after a hash of its content, `eval_md5_...`, so equal results on two traces share one. Those get an id made from the trace and the old id.

## Alternatives

- **Write events into ClickHouse, as the removed tool did.** Faster, but it skips redaction and cost, and breaks each time an event or a table changes.
- **Let the rollups drop repeated inserts on a single server too.** The setting for that, `non_replicated_deduplication_window`, also drops equal rows of live traffic: twelve spans with the same numbers in one hour counted as one. Writing the rollups last needs no change to the tables.
- **A longer time limit on the OTLP door.** Any sender could then store old traces, and alerts and evaluations would run on them.
- **Do not count any imported trace.** A sender could then use the door for its live traffic.
- **Recognise history by age alone.** A trace of yesterday imported today would raise alerts, and a late but live span would not count.

## Consequences

- An install opens the door for the time of the import and closes it after. While it is open, any key that may write traces may use it.
- The history takes the worker's time. Its commands run in at most 8 lanes for traces and 4 for evaluations per project, so other projects and live traces keep their share.
- Coding-agent sessions are not built from traces written many at a time, and live pages are not told about them.
- On a single ClickHouse server, a worker that stops in the instant between the rollup insert and the acknowledgement of its job counts that batch twice in the hourly rollups. The traces and evaluations themselves stay right.
- When the rollup insert of an import is refused, and another sender reports the same evaluation before the retry, the hourly rollups may leave that evaluation out. The live report is skipped as a repeat of the imported one, and the event log then keeps only the live one, so the retry does not find its own.
- Topics, annotations, simulations, experiments and optimisation steps are not part of a trace import.

## References

- [`modules/trace/specs/trace-import.feature`](../../../modules/trace/specs/trace-import.feature)
- [`docs/self-hosting/upgrade-v3.mdx`](../../../docs/self-hosting/upgrade-v3.mdx): the guide
