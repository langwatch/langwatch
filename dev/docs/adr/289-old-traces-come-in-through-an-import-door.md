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
3. **The same pipeline.** An imported span goes through `record_span` like any other, so redaction, cost, the projections and the data-privacy policies apply. Nothing writes to ClickHouse directly.
4. **A mark only the door can write.** The span carries `langwatch.reserved.imported`. `record_span` first strips the whole `langwatch.reserved.` namespace from what a sender wrote, on the span, its resource and nested maps, and then writes the mark from a flag on its command. OTLP, the collector and the SDKs have no field that sets the flag. It is part of the command, so it is there after a queue retry and when the span's content was spooled, and part of the stored event, so a replay reads the same.
5. **Traces of earlier months do not count towards the plan.** An imported span that started before the UTC calendar month it arrives in writes no billable event and no trace for the month. An imported span of the current month counts and asks the plan like any other, so the door is no way around the limit. A trace is judged by its earliest span at the door and by each span in the meter: a trace that runs over the end of a month counts.
6. **The uncounted traces are logged.** Every request logs `projectId`, `uncountedTraces`, `countedTraces` and `refusedTraces` under `langwatch:trace:import`, so an operator can see what the plan's month leaves out.
7. **Nothing reacts to an imported trace.** Online evaluations, trace automations, graph alerts and the `trace_failed` fact skip a marked span, whatever its age. The door names an origin, `application` when the sender gives none, because a trace without one is announced again once its origin is resolved.
8. **An imported evaluation keeps its id, type, inputs and time**, and is recorded under the origin `backfill`. No alert, automation or bill follows that origin. That holds for evaluations of the current month too: the result was paid for where it ran.
9. **A trace the project would delete at once is refused.** The door rejects one older than the project's trace retention, and the command refuses to start.

## The command

`cmd/esimport` reads Elasticsearch or OpenSearch, oldest trace first, and only searches. It turns the shapes versions 1 and 2 wrote into the door's one shape, so the door knows nothing about Elasticsearch. After each page it writes a checkpoint. A run that goes on from a checkpoint asks LangWatch which traces of the next page it holds, because a span sent again after an hour is counted twice. At the end it compares the counts month by month.

Version 1 named an evaluation after its evaluator, the same id on every trace. LangWatch now keeps one evaluation per id in a project, so the command gives those an id made from the trace.

## Alternatives

- **Write events into ClickHouse, as the removed tool did.** Faster, but it skips redaction and cost, and breaks each time an event or a table changes.
- **A longer time limit on the OTLP door.** Any sender could then store old traces, and alerts and evaluations would run on them.
- **Do not count any imported trace.** A sender could then use the door for its live traffic.
- **Recognise history by age alone.** A trace of yesterday imported today would raise alerts, and a late but live span would not count.

## Consequences

- An install opens the door for the time of the import and closes it after. While it is open, any key that may write traces may use it.
- The history takes the worker's time, as live traces do. How long depends on the install.
- Topics, annotations, simulations, experiments and optimisation steps are not part of a trace import.

## References

- [`modules/trace/specs/trace-import.feature`](../../../modules/trace/specs/trace-import.feature)
- [`docs/self-hosting/upgrade-v3.mdx`](../../../docs/self-hosting/upgrade-v3.mdx): the guide
