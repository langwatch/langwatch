# ADR-251: A trace id that addresses no trace is refused where it enters

**Date:** 2026-12-15

**Status:** Accepted

> One rule refuses a span whose **trace id is blank or holds a NUL byte** (and, over **OTLP**, the **all-zero id**) at **every place a span enters the trace module with an id it did not mint**: per span over OTLP, per request at the REST doors.

## Context

Ingestion stored spans whose trace id was empty, whitespace, NUL-only, held a NUL byte, or was the all-zero OTLP id. Nothing at any door looked at the id's value: `idSchema` (`packages/otlp/src/trace-request.ts`) only turns protobuf bytes into hex, and the collector refused only a missing body-level `trace_id`.

Those spans then failed downstream. An empty id fails every lookup schema that wants `min(1)`, so seven event-sourcing consumers retried and blocked their groups (langwatch/langwatch#10606 now skips already-stored blank ids). A NUL byte inside an id made a Postgres text write fail in nurturing's trace-day fold (langwatch/langwatch#10507 now strips it there). Every other Postgres write keyed by a trace id has the same exposure. An all-zero or NUL-only id collects unrelated spans under one trace.

OpenTelemetry defines a trace id as 16 bytes and the all-zero value as invalid. The REST collector, tracked events and the metadata route take free-form ids (`trace-123` in our own docs).

Where spans enter with an id from outside the trace module:

| Entry          | Path                                                                                                                                                  | Today's answer to a bad id                                                     |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| OTLP           | `POST /api/otel/v1/traces` and `TraceApi.otlpTraces` (also the governance receiver, the pull worker, seedgen), into `TraceIngestionService.admitSpan` | stored                                                                         |
| Collector      | `POST /api/collector`, `resolveTraceId`                                                                                                               | missing body id: 400; blank span id with no body id, whitespace or NUL: stored |
| Tracked events | `POST /api/track_event`, `POST /api/events/track`, `trackEventFromRequest`                                                                            | stored                                                                         |
| Metadata       | `app.updateTraceMetadata`, called by REST `PATCH /api/traces/:traceId/metadata` and tRPC `traces.changeMetadata`                                      | stored (synthetic span)                                                        |
| Module API     | `TraceApi.recordSpan`, `TraceApi.recordCapturedSpan` (gateway settlement, scenario voice and HTTP agent tests, sign-up screening)                     | stored                                                                         |

## Decision

1. **One rule, one file.** `traceIdVerdictOf({ traceId, format })` in `modules/trace/process/src/features/ingestion/rules/trace-id-admission.rules.ts` returns `names_a_trace` or the reason it cannot. Every entry above asks it. It lives in trace's process package because every caller is a trace door; no other module needs it.
2. **What is refused.** `blank`: nothing left after `trim()`. `nul_byte`: U+0000 anywhere. `zero`: exactly 32 `0` characters (the 16-zero-byte id), only for `format: "otlp"`. Free-form ids have no invalid value but blank and NUL, so `"0"` stays a valid collector id.
3. **What stays admitted.** Non-hex strings, base64 strings and ids of the wrong length. Our own demo seed and many senders send such ids today, they break nothing downstream, and refusing them would drop whole traces from senders that work.
4. **The rule judges the id as the entry decoded it.** Protobuf bytes become hex first, so a NUL byte there is `00`, not a NUL. A JSON body sent without a JSON content type goes through the parser's fallback, which re-encodes it through protobuf and so base64-decodes every id before admission (`packages/otlp/src/body.ts`); the rule judges that rewritten id. The rewrite itself is a separate defect (open question 1).
5. **OTLP refuses the span, not the request.** The span is dropped; `partialSuccess.rejectedSpans` counts it and `partialSuccess.errorMessage` names the reason (`span trace id holds a NUL byte`); the rest of the batch is recorded; HTTP 200. This is how the door already refuses an aged span or an unstorable time, and a sender does not retry a partial success. The message names each distinct reason once, with its span count when more than one (`(5000 spans)`), and stops at 2048 characters, so a large refused batch cannot grow the answer.
6. **The REST entries refuse the request.** A collector request is one trace, so a bad resolved id, or a bad id on any one of its spans, answers 400 with the reason, as a missing id does today. Tracked events answer 400 (`tracked_event_invalid`). Metadata and the module API throw `ValidationError` (422) before any span is recorded; the gateway and voice callers already catch and log.
7. **No new metric.** OTLP refusals are `trace_ingestion_spans_total{outcome="dropped"}`, which ADR-054 item 6 defines as invalid input. Every entry writes one warning per request with counts by reason; the tenant id is a log field, never a label.
8. **No flag.** Reverting the change is the rollback. It restores admission from then on; refused spans are not recovered, because the sender was told and does not resend.

## Constants

| Name              | Value                                                         | Purpose                          |
| ----------------- | ------------------------------------------------------------- | -------------------------------- |
| reason `blank`    | phrase `is empty or only whitespace`                          | every entry                      |
| reason `nul_byte` | phrase `holds a NUL byte`                                     | every entry                      |
| reason `zero`     | phrase `is all zeros, which OpenTelemetry defines as invalid` | OTLP only; exactly 32 `0`        |
| OTLP message      | `span trace id <phrase>`, `(<n> spans)` when n > 1            | in `partialSuccess.errorMessage` |
| errorMessage cap  | 2048 characters                                               | every OTLP answer                |
| REST message      | `Trace ID <phrase>`; tracked events `trace_id <phrase>`       | 400 / 422 body                   |
| Warning line      | `Refused spans whose trace id cannot name a trace`            | one per refused request          |

## Invariants

| Invariant                                                                               | How it holds                                                                                          |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| No span with a blank or NUL trace id from outside trace reaches the record-span command | Each entry asks the rule before it hands off; one bound test per entry                                |
| A bad span never costs its good neighbours over OTLP                                    | Partial success; door test posts a bad and a good span together, JSON and protobuf                    |
| A conforming OpenTelemetry exporter loses nothing                                       | SDK exporters mint 16 random bytes; non-hex, base64 and odd lengths stay admitted (rule's unit table) |
| Stored events are not judged by this rule                                               | It runs at entries only; derived spans from stored events (tracked-event-sync) are the #10606 class   |

## Assumptions

| Assumption                                                                                 | What breaks if false                                                                                 |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Few senders send such ids                                                                  | Those senders lose spans; the share is unmeasured (production is read-only to this work)             |
| Internal producers mint valid ids (OTel span contexts, sha256 hex, generated traceparents) | A producer that mints a blank id now gets a `ValidationError`; gateway and voice log it and carry on |
| A NUL byte inside an id is a sender defect                                                 | A sender relying on it loses those spans; such ids already fail Postgres writes                      |

## Gates

| Path                                                       | Reversible?             | Blast radius        | Required gate                                                                                  |
| ---------------------------------------------------------- | ----------------------- | ------------------- | ---------------------------------------------------------------------------------------------- |
| OTLP per-span refusal                                      | No for refused spans    | Senders of such ids | Door test at the real router (JSON + protobuf), human PR review, before/after on a local stack |
| Collector / tracked events / metadata / module API refusal | No for refused requests | Same                | Bound test per entry, human PR review                                                          |
| Rule definition                                            | Yes                     | Every entry         | Unit table, including ids that must stay admitted                                              |
| Docs                                                       | Yes                     | Readers             | none                                                                                           |

## Schema

None. No stored shape, migration or event type changes.

## Rejected alternatives

- Refuse the whole OTLP request: loses the good spans in a mixed batch.
- Refine `idSchema` in `packages/otlp`: a zod message instead of a named reason, and it would also hit span ids, parent ids and links.
- Full OTLP conformance (32 hex characters): refuses base64 and free-form senders that work today, including our own demo seed.
- NUL-only (match #10606's `addressesATrace`): leaves the Postgres failure open for ids with a NUL inside.
- All-zero at every entry: `0` is a legitimate free-form collector id.
- A guard in the record-span command: a refusal there counts as a failed handoff, which answers 503 and the sender retries for ever.
- A guard in `recordTrackedEvent`: tracked-event-sync calls it from stored events; a throw there would block its group.
- A new `trace_ingestion_refused_trace_ids_total` counter: duplicates the `dropped` outcome (ADR-054 items 4 and 6).
- A feature flag: adds a config path for a change whose rollback is a revert.

## Consequences

- Positive: new blank and NUL ids stop at the door, so the downstream skips in #10606 and the NUL strip in #10507 only ever meet already-stored data. Senders are told why in the answer.
- Negative: a sender that sends such ids loses those spans for good, and their share is unmeasured. The Python OTLP exporter does not read `partialSuccess`, so such a sender sees only our docs and their missing traces.
- Neutral: once #10606 lands, its `addressesATrace` and this rule's `blank` test should share one definition.

## Open questions

1. The OTLP fallback for JSON sent without a JSON content type base64-decodes every id, valid hex included. Fixing it changes those senders' stored ids. Follow-up issue.
2. tracked-event-sync re-records a tracked event on a stored span's aggregate id, blank included. Belongs with the #10606 consumers.
3. Span ids, parent span ids and link ids are not checked. Nothing is known to break on them.

## Revisions

- v1 (2026-12-15) - Framing and forks taken as the recommended defaults under Sergio Esteban's standing pre-approval (captain). Red-team before drafting: three refuters and an other-vendor judge over three rounds. Round 1 added the collector's per-span ids, tracked events and metadata, narrowed all-zero to OTLP, and dropped the new counter. Round 2 added the module API, moved the metadata check to the app method (REST and tRPC), and kept tracked-event-sync out. Round 3 passed it narrowed. Dissent that lost: a NUL inside an id should stay admitted (a production sender sends them); kept refused because the owner asked for NUL ids to be refused and those ids fail Postgres writes.
- v2 (2026-12-15) - The cause challenge (two refuters, other-vendor judge) found that a batch of thousands of refused spans repeated the same reason thousands of times in `partialSuccess.errorMessage`. Decision 5 now names each reason once with its count and caps the message at 2048 characters; Constants list the shipped messages and the warning line. Decision 1's rule answers `names_a_trace` instead of `null`, as the repo's lint asks of a function with an outcome. Captain: Sergio Esteban, standing pre-approval.
