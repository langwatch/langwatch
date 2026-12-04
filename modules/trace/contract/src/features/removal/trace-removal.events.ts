/**
 * Facts of trace removal (ADR-217). Archive and restore sit on trace's `trace_removal` pipeline,
 * one event per chunk of traces; an erasure request is its own `trace_erasure` aggregate, tenant
 * the organization. Peer owners react to `traces_marked` and erase only their own rows (§9.1).
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

import { traceErasureSources, traceErasureSubjectKinds } from "./trace-removal.schemas.ts";

/** The most traces one removal event names; a larger selection is sent as several events. */
export const TRACE_REMOVAL_EVENT_CHUNK_SIZE = 1000;

/**
 * Every owner whose erasure a request waits for before it is done. trace and `stored-object`
 * (media) are recorded by trace; each peer records `lw.<owner>.trace_rows_erased`, which trace
 * folds. Add a peer only together with its facts (trace-erasure-owners.rules.ts).
 */
export const TRACE_ERASURE_OWNERS = [
  "trace",
  "stored-object",
  "evaluation",
  "instant-eval",
  "analytics",
  "log",
  "coding-agent",
  "scenario",
  "governance",
  "experiment",
  "annotation",
  "data-retention",
  "automation",
  "gateway",
  "webhook",
] as const;
export type TraceErasureOwner = (typeof TRACE_ERASURE_OWNERS)[number];

export const TRACE_ARCHIVED_EVENT_TYPE = "lw.trace.archived" as const;
export const TRACE_RESTORED_EVENT_TYPE = "lw.trace.restored" as const;
export const TRACE_ERASURE_REQUESTED_EVENT_TYPE = "lw.trace_erasure.requested" as const;
export const TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE = "lw.trace_erasure.traces_marked" as const;
export const TRACE_ERASURE_ERASING_STARTED_EVENT_TYPE = "lw.trace_erasure.erasing_started" as const;
export const TRACE_ERASURE_TRACES_ERASED_EVENT_TYPE = "lw.trace_erasure.traces_erased" as const;
export const TRACE_ERASURE_COMPLETED_EVENT_TYPE = "lw.trace_erasure.completed" as const;
export const TRACE_ERASURE_FAILED_EVENT_TYPE = "lw.trace_erasure.failed" as const;
export const TRACE_ERASURE_RETRIED_EVENT_TYPE = "lw.trace_erasure.retried" as const;
export const TRACE_ERASURE_MARKING_FINISHED_EVENT_TYPE =
  "lw.trace_erasure.marking_finished" as const;
export const TRACE_ERASURE_MARKING_FAILED_EVENT_TYPE = "lw.trace_erasure.marking_failed" as const;

/** The longest failure reason a `failed` event keeps; longer messages are cut. */
export const TRACE_ERASURE_FAILURE_REASON_MAX_LENGTH = 500;

const chunkTraceIdsSchema = z.array(z.string().min(1)).min(1).max(TRACE_REMOVAL_EVENT_CHUNK_SIZE);

const traceArchivedEventDataSchemaDefinition = z.object({
  projectId: z.string().min(1),
  archivedByUserId: z.string().min(1),
  traces: z
    .array(
      z.object({
        traceId: z.string().min(1),
        /** The trace's own OccurredAt, epoch ms; the removal time when unknown. */
        occurredAt: z.number().int().nonnegative(),
        /** When the project's retention erases it, epoch ms; null when kept forever. */
        eraseAt: z.number().int().nonnegative().nullable(),
      }),
    )
    .min(1)
    .max(TRACE_REMOVAL_EVENT_CHUNK_SIZE),
});
export interface TraceArchivedEventDataSchema extends Named<
  typeof traceArchivedEventDataSchemaDefinition
> {}
export const traceArchivedEventDataSchema: TraceArchivedEventDataSchema =
  traceArchivedEventDataSchemaDefinition;
export type TraceArchivedEventData = z.infer<typeof traceArchivedEventDataSchema>;

const traceRestoredEventDataSchemaDefinition = z.object({
  projectId: z.string().min(1),
  restoredByUserId: z.string().min(1),
  traceIds: chunkTraceIdsSchema,
});
export interface TraceRestoredEventDataSchema extends Named<
  typeof traceRestoredEventDataSchemaDefinition
> {}
export const traceRestoredEventDataSchema: TraceRestoredEventDataSchema =
  traceRestoredEventDataSchemaDefinition;
export type TraceRestoredEventData = z.infer<typeof traceRestoredEventDataSchema>;

/** The record of an erasure request: who asked, for whom, where; never any trace content. */
const traceErasureRequestedEventDataSchemaDefinition = z.object({
  requestId: z.string().min(1),
  organizationId: z.string().min(1),
  requestedByUserId: z.string().min(1),
  reference: z.string().nullable(),
  subject: z.object({
    kind: z.enum(traceErasureSubjectKinds),
    /** The user ID as typed, for a person's erasure; null for selected traces. */
    userId: z.string().nullable(),
  }),
  source: z.enum(traceErasureSources),
  projectIds: z.array(z.string().min(1)).min(1),
  traceCount: z.number().int().nonnegative(),
});
export interface TraceErasureRequestedEventDataSchema extends Named<
  typeof traceErasureRequestedEventDataSchemaDefinition
> {}
export const traceErasureRequestedEventDataSchema: TraceErasureRequestedEventDataSchema =
  traceErasureRequestedEventDataSchemaDefinition;
export type TraceErasureRequestedEventData = z.infer<typeof traceErasureRequestedEventDataSchema>;

/** One chunk of a project's traces, hidden at once and waiting for every owner to erase them. */
const traceErasureTracesMarkedEventDataSchemaDefinition = z.object({
  requestId: z.string().min(1),
  organizationId: z.string().min(1),
  projectId: z.string().min(1),
  requestedByUserId: z.string().min(1),
  traceIds: chunkTraceIdsSchema,
  /** This chunk's place in its project; the count is absent while more may follow. */
  chunk: z.object({
    index: z.number().int().nonnegative(),
    count: z.number().int().positive().optional(),
  }),
  /** Set while a person's traces are marked page by page: the next page follows this one. */
  forUserId: z.string().min(1).optional(),
  /** The owners a retry marks the chunk again for, those that failed; absent means all. */
  owners: z.array(z.string().min(1)).min(1).optional(),
  /** Epoch ms before which we received no fact about these traces; a log read starts there. */
  tracesFromMs: z.number().int().positive().optional(),
});
export interface TraceErasureTracesMarkedEventDataSchema extends Named<
  typeof traceErasureTracesMarkedEventDataSchemaDefinition
> {}
export const traceErasureTracesMarkedEventDataSchema: TraceErasureTracesMarkedEventDataSchema =
  traceErasureTracesMarkedEventDataSchemaDefinition;
export type TraceErasureTracesMarkedEventData = z.infer<
  typeof traceErasureTracesMarkedEventDataSchema
>;

const traceErasureErasingStartedEventDataSchemaDefinition = z.object({
  requestId: z.string().min(1),
  projectId: z.string().min(1),
  owner: z.string().min(1),
});
export interface TraceErasureErasingStartedEventDataSchema extends Named<
  typeof traceErasureErasingStartedEventDataSchemaDefinition
> {}
export const traceErasureErasingStartedEventDataSchema: TraceErasureErasingStartedEventDataSchema =
  traceErasureErasingStartedEventDataSchemaDefinition;
export type TraceErasureErasingStartedEventData = z.infer<
  typeof traceErasureErasingStartedEventDataSchema
>;

/**
 * The fact a peer owner records on its own pipeline as `lw.<owner>.trace_rows_erased` once it
 * erased its rows of one marked chunk; trace folds it as that owner's `traces_erased`
 * (ADR-217 §5, ARCHITECTURE §9.1).
 */
const traceRowsErasedEventDataSchemaDefinition = z.object({
  requestId: z.string().min(1),
  organizationId: z.string().min(1),
  projectId: z.string().min(1),
  chunkIndex: z.number().int().nonnegative(),
  erasedTraceCount: z.number().int().nonnegative(),
});
export interface TraceRowsErasedEventDataSchema extends Named<
  typeof traceRowsErasedEventDataSchemaDefinition
> {}
export const traceRowsErasedEventDataSchema: TraceRowsErasedEventDataSchema =
  traceRowsErasedEventDataSchemaDefinition;
export type TraceRowsErasedEventData = z.infer<typeof traceRowsErasedEventDataSchema>;

/**
 * The fact a peer owner records as `lw.<owner>.trace_rows_erase_failed` once its retries for one
 * marked chunk ran out; trace folds it as that owner's failure. The chunk's trace ids let a retry
 * mark it again, the marked event's id keeps a later failure of a re-marked chunk its own fact.
 */
const traceRowsEraseFailedEventDataSchemaDefinition = z.object({
  requestId: z.string().min(1),
  organizationId: z.string().min(1),
  projectId: z.string().min(1),
  chunkIndex: z.number().int().nonnegative(),
  traceIds: chunkTraceIdsSchema,
  markedEventId: z.string().min(1),
  reason: z.string().max(TRACE_ERASURE_FAILURE_REASON_MAX_LENGTH),
});
export interface TraceRowsEraseFailedEventDataSchema extends Named<
  typeof traceRowsEraseFailedEventDataSchemaDefinition
> {}
export const traceRowsEraseFailedEventDataSchema: TraceRowsEraseFailedEventDataSchema =
  traceRowsEraseFailedEventDataSchemaDefinition;
export type TraceRowsEraseFailedEventData = z.infer<typeof traceRowsEraseFailedEventDataSchema>;

/** One owner erased its rows for one marked chunk. */
const traceErasureTracesErasedEventDataSchemaDefinition = z.object({
  requestId: z.string().min(1),
  projectId: z.string().min(1),
  owner: z.string().min(1),
  chunkIndex: z.number().int().nonnegative(),
  erasedTraceCount: z.number().int().nonnegative(),
});
export interface TraceErasureTracesErasedEventDataSchema extends Named<
  typeof traceErasureTracesErasedEventDataSchemaDefinition
> {}
export const traceErasureTracesErasedEventDataSchema: TraceErasureTracesErasedEventDataSchema =
  traceErasureTracesErasedEventDataSchemaDefinition;
export type TraceErasureTracesErasedEventData = z.infer<
  typeof traceErasureTracesErasedEventDataSchema
>;

const traceErasureCompletedEventDataSchemaDefinition = z.object({
  requestId: z.string().min(1),
  erasedTraceCount: z.number().int().nonnegative(),
});
export interface TraceErasureCompletedEventDataSchema extends Named<
  typeof traceErasureCompletedEventDataSchemaDefinition
> {}
export const traceErasureCompletedEventDataSchema: TraceErasureCompletedEventDataSchema =
  traceErasureCompletedEventDataSchemaDefinition;
export type TraceErasureCompletedEventData = z.infer<typeof traceErasureCompletedEventDataSchema>;

/**
 * An owner gave up on one marked chunk after its retries ran out; the request reads failed. It
 * names the chunk's traces so a retry can mark them again.
 */
const traceErasureFailedEventDataSchemaDefinition = z.object({
  requestId: z.string().min(1),
  projectId: z.string().min(1),
  owner: z.string().min(1),
  chunkIndex: z.number().int().nonnegative(),
  traceIds: chunkTraceIdsSchema,
  reason: z.string().max(TRACE_ERASURE_FAILURE_REASON_MAX_LENGTH),
});
export interface TraceErasureFailedEventDataSchema extends Named<
  typeof traceErasureFailedEventDataSchemaDefinition
> {}
export const traceErasureFailedEventDataSchema: TraceErasureFailedEventDataSchema =
  traceErasureFailedEventDataSchemaDefinition;
export type TraceErasureFailedEventData = z.infer<typeof traceErasureFailedEventDataSchema>;

/** Where the marking of one project's traces goes on: after this trace id, as this chunk. */
const markingCursorSchema = z.object({
  projectId: z.string().min(1),
  nextChunkIndex: z.number().int().nonnegative(),
  afterTraceId: z.string(),
});
export type TraceErasureMarkingCursor = z.infer<typeof markingCursorSchema>;

/** Every trace of one project that carries the request's user ID is marked. */
const traceErasureMarkingFinishedEventDataSchemaDefinition = z.object({
  requestId: z.string().min(1),
  projectId: z.string().min(1),
  /** 0 when the project held none of them any more. */
  chunkCount: z.number().int().nonnegative(),
});
export interface TraceErasureMarkingFinishedEventDataSchema extends Named<
  typeof traceErasureMarkingFinishedEventDataSchemaDefinition
> {}
export const traceErasureMarkingFinishedEventDataSchema: TraceErasureMarkingFinishedEventDataSchema =
  traceErasureMarkingFinishedEventDataSchemaDefinition;
export type TraceErasureMarkingFinishedEventData = z.infer<
  typeof traceErasureMarkingFinishedEventDataSchema
>;

/** Marking one project's traces ran out of retries; a retry goes on from the cursor. */
const traceErasureMarkingFailedEventDataSchemaDefinition = z.object({
  requestId: z.string().min(1),
  ...markingCursorSchema.shape,
  reason: z.string().max(TRACE_ERASURE_FAILURE_REASON_MAX_LENGTH),
});
export interface TraceErasureMarkingFailedEventDataSchema extends Named<
  typeof traceErasureMarkingFailedEventDataSchemaDefinition
> {}
export const traceErasureMarkingFailedEventDataSchema: TraceErasureMarkingFailedEventDataSchema =
  traceErasureMarkingFailedEventDataSchemaDefinition;
export type TraceErasureMarkingFailedEventData = z.infer<
  typeof traceErasureMarkingFailedEventDataSchema
>;

/** A project admin retried a failed request; its failed chunks are marked again with it. */
const traceErasureRetriedEventDataSchemaDefinition = z.object({
  requestId: z.string().min(1),
  retriedByUserId: z.string().min(1),
  /** The request's retries so far, this one included. */
  retry: z.number().int().positive(),
  chunks: z.array(
    z.object({ projectId: z.string().min(1), chunkIndex: z.number().int().nonnegative() }),
  ),
  /** The projects whose marking stopped, and where each goes on. */
  markings: z.array(markingCursorSchema).optional(),
});
export interface TraceErasureRetriedEventDataSchema extends Named<
  typeof traceErasureRetriedEventDataSchemaDefinition
> {}
export const traceErasureRetriedEventDataSchema: TraceErasureRetriedEventDataSchema =
  traceErasureRetriedEventDataSchemaDefinition;
export type TraceErasureRetriedEventData = z.infer<typeof traceErasureRetriedEventDataSchema>;

/**
 * What every erasure owner shares when a marked chunk keeps failing (ADR-217 §5): the bound on
 * deliveries, the owners filter a retry marks with, and the reason a failed fact keeps.
 */
/**
 * Deliveries a marked chunk gets before an owner gives up and records it failed: twelve retries,
 * about 27 minutes of the queue's 500ms-doubling backoff capped at 600s, well under the queue's
 * own 25. Precedent: TRACE_EVALUATION_TRIGGER_SUMMARY_ATTEMPTS in evaluation.
 */
export const TRACE_ERASURE_CHUNK_ATTEMPTS = 13;

/** Whether this owner erases the marked chunk: a retry marks it only for the owners that failed. */
export function isMarkedForOwner({
  marked,
  owner,
}: {
  marked: Pick<TraceErasureTracesMarkedEventData, "owners">;
  owner: string;
}): boolean {
  return marked.owners === undefined || marked.owners.includes(owner);
}

/** Whether a failed delivery is retried; the last one records the chunk failed instead. */
export function hasErasureAttemptsLeft({
  deliveryAttempt,
}: {
  /** The queue's 1-based delivery attempt; absent counts as the first. */
  deliveryAttempt?: number | undefined;
}): boolean {
  return (deliveryAttempt ?? 1) < TRACE_ERASURE_CHUNK_ATTEMPTS;
}

/** The error's message, cut to fit the failed fact; it never carries row values. */
export function traceErasureFailureReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const reason = message.trim() || "Erasing failed";
  return reason.slice(0, TRACE_ERASURE_FAILURE_REASON_MAX_LENGTH);
}
