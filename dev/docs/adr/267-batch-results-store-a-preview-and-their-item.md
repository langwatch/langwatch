# ADR-267: A batch item's result stores a preview and its item, not its inputs

**Date:** 2026-12-20

**Status:** Proposed

**Builds on:** [ADR-172](172-oversized-payloads-live-under-expirable-prefixes.md) (the offload marker),
[ADR-261](261-online-evaluation-batch-level.md) (the batch level),
[ADR-262](262-online-evaluation-topic-clustering.md) (the topic clustering engine).

> One line: a batch item's result stores the offload marker with a preview of at most 16 KiB and
> the item it came from (trace, conversation, evaluation, window), never an inline copy and never
> an object; a read of its inputs runs the evaluation's page pass again for that item.

## Context

Every result stores its inputs in `evaluation_runs.Inputs`: inline up to 1 MiB, as an object with
a 16 KiB preview up to 50 MiB, and only the preview above that. A batch item is a trace or a
conversation we already store, and a window judges up to 10,000 of them, so a batch result kept a
second copy of data the trace already holds.

## Decision

1. **What is stored.** A result whose command carries `batch` stores
   `{ "__lw_stored_object": { id: "", sizeBytes, sha256: null, preview, truncatedPreview,
batchItem } }`, where `batchItem` is `{ monitorId, traceId, conversationId, periodStartMs,
periodEndMs }` and the preview is the first 16 KiB of the serialized inputs. The marker is
   written in `EvaluationReportedEventService`, before the offload, so the operator switch that
   keeps offloaded inputs inline does not apply and nothing is uploaded.
2. **What is read.** `EvaluationBatchItemInputsService` resolves stored inputs for every reader
   (the trace drawer's `getEvaluationInputs`, `EvaluationApi.resolveRunInputs` for dataset rows).
   For a batch marker it reads the evaluation through `MonitorApi`, runs its page pass for the
   item's trace (and conversation, over `conversations`) inside the item's window through
   `AnalyticsApi`, and answers the plan's variables. Any other stored inputs resolve as before.
3. **When the read cannot run.** A deleted evaluation, a statement with no variables, a refusal by
   the LangWatchQL limit or a failed read answers the marker, which readers show as its preview.
   `resolveRunInputs` serves jobs (an automation adding the result to a dataset), so there a
   refusal or a failed read throws and the job is retried; no row is written without its
   variables. A deleted evaluation or a vanished item still answers no inputs, as an object that
   is gone does.
4. **Trace and conversation levels keep today's limits.** Their inputs are what the judge saw.

## Rationale / Trade-offs

The marker shape is the one every reader already turns into a preview: `id: ""` names no object,
so the previous release's resolver returns it unchanged and its drawer shows the preview (main)
or the marker's fields (3.37.0, which has no batch level). The price is that a batch item's inputs
are what the statement reads now, not a snapshot: an edited statement or erased trace changes or
removes them, and each read costs one page pass against the project's LangWatchQL limit.

## Consequences

- A batch result stores at most about 16.5 KiB of inputs, down from up to 256 KiB carried
  variables (the batch command's own bound).
- No object storage writes for batch results.
- The LangWatchQL `evaluations` view's `CapturedInputs` shows the marker for batch results.

## References

- Spec: `modules/evaluation/specs/online-evaluation-batch-level.feature`
- Spec: `specs/traces-v2/evaluation-inputs-lazy-load.feature`
