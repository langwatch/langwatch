import type { Named } from "@langwatch/module";
import { z } from "zod";

/** Exact output shape of the existing `traces.spanTreePaginated` route. */
const spanTreeNodeSchemaDefinition = z.object({
  spanId: z.string(),
  parentSpanId: z.string().nullable(),
  name: z.string(),
  type: z.string().nullable(),
  startTimeMs: z.number(),
  endTimeMs: z.number(),
  durationMs: z.number(),
  status: z.enum(["ok", "error", "unset"]),
  model: z.string().nullable(),
  toolName: z.string().nullish(),
  cost: z.number().nullish(),
  inputTokens: z.number().nullish(),
  outputTokens: z.number().nullish(),
  cacheReadTokens: z.number().nullish(),
  cacheCreationTokens: z.number().nullish(),
  updatedAtMs: z.number().nullish(),
  /** Set only on a span braided in from another project (ADR-201 §5); absent: the reader's own. */
  ownerProjectId: z.string().nullish(),
  /** The agent the span names (`gen_ai.agent.name`, else `.id`); null when it names none. */
  agentName: z.string().nullish(),
  /** True when the span is an A2A call, by the same classifier as the agent call graph. */
  isA2aCall: z.boolean().nullish(),
});
export interface SpanTreeNodeSchema extends Named<typeof spanTreeNodeSchemaDefinition> {}
export const spanTreeNodeSchema: SpanTreeNodeSchema = spanTreeNodeSchemaDefinition;

export type SpanTreeNode = z.infer<typeof spanTreeNodeSchema>;

const spanTreeCursorSchemaDefinition = z.object({
  startTimeMs: z.number().int().min(0),
  spanId: z.string().min(1).max(128),
  /** The last span's owner, null for the reader's own; absent on a cursor made before braids. */
  ownerProjectId: z.string().min(1).max(128).nullish(),
});
export interface SpanTreeCursorSchema extends Named<typeof spanTreeCursorSchemaDefinition> {}
export const spanTreeCursorSchema: SpanTreeCursorSchema = spanTreeCursorSchemaDefinition;

export type SpanTreeCursor = z.infer<typeof spanTreeCursorSchema>;

const spanTreePageSchemaDefinition = z.object({
  nodes: z.array(spanTreeNodeSchema),
  nextCursor: spanTreeCursorSchema.nullable(),
});
export interface SpanTreePageSchema extends Named<typeof spanTreePageSchemaDefinition> {}
export const spanTreePageSchema: SpanTreePageSchema = spanTreePageSchemaDefinition;

export type SpanTreePage = z.infer<typeof spanTreePageSchema>;

const TRACE_ID_BYTES = 16;
const SPAN_ID_BYTES = 8;

/**
 * Lowercase-hex random id matching the OpenTelemetry id format (32 hex chars
 * for trace ids, 16 for span ids), via the global Web Crypto API so it works
 * the same on the server and in the bundled client.
 */
const generateRandomHexId = (byteCount: number): string => {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
};

export const generateOtelTraceId = (): string => generateRandomHexId(TRACE_ID_BYTES);

export const generateOtelSpanId = (): string => generateRandomHexId(SPAN_ID_BYTES);

/**
 * Wire shapes of `traceRemoval.*`: archive, restore and GDPR erasure of traces (ADR-217).
 * Spec: modules/trace/specs/trace-removal.feature
 */

/** The most trace ids one archive, restore or erasure call names. */
export const TRACE_REMOVAL_MAX_TRACE_IDS = 5000;
/** The longest reference (a ticket or DSR number) an erasure request keeps. */
export const TRACE_ERASURE_REFERENCE_MAX_LENGTH = 200;

const traceIdsSchema = z.array(z.string().min(1)).min(1).max(TRACE_REMOVAL_MAX_TRACE_IDS);
const referenceSchema = z.string().max(TRACE_ERASURE_REFERENCE_MAX_LENGTH);
/** A user ID as the customer's SDK sent it; kept as typed, refused when blank. */
const subjectUserIdSchema = z
  .string()
  .min(1)
  .max(512)
  .regex(/\S/, "A user ID needs at least one character that is not a space.");

export const traceRemovalStates = ["visible", "archived", "deleted"] as const;
export type TraceRemovalState = (typeof traceRemovalStates)[number];

export const traceErasureStatuses = ["marked", "erasing", "done", "failed"] as const;
export type TraceErasureStatus = (typeof traceErasureStatuses)[number];

export const traceErasureSubjectKinds = ["traces", "user_id"] as const;
export type TraceErasureSubjectKind = (typeof traceErasureSubjectKinds)[number];

/** Where the request was filed: the trace drawer, the traces table, or Settings, Data deletion. */
export const traceErasureSources = ["drawer", "table", "settings"] as const;
export type TraceErasureSource = (typeof traceErasureSources)[number];

export const traceErasureTimelineKinds = [
  "requested",
  "marked",
  "erasing_started",
  "project_erased",
  "done",
  "failed",
  "retried",
] as const;
export type TraceErasureTimelineKind = (typeof traceErasureTimelineKinds)[number];

const traceSelectionInputSchemaDefinition = z.object({
  projectId: z.string().min(1),
  traceIds: traceIdsSchema,
});
export interface TraceSelectionInputSchema extends Named<
  typeof traceSelectionInputSchemaDefinition
> {}
export const traceSelectionInputSchema: TraceSelectionInputSchema =
  traceSelectionInputSchemaDefinition;
export type TraceSelectionInput = z.infer<typeof traceSelectionInputSchema>;

const traceArchiveResultSchemaDefinition = z.object({
  archived: z.number().int().nonnegative(),
  /** When the archived traces are erased by retention, epoch ms; the earliest of them. */
  eraseAt: z.number().int().nullable(),
});
export interface TraceArchiveResultSchema extends Named<
  typeof traceArchiveResultSchemaDefinition
> {}
export const traceArchiveResultSchema: TraceArchiveResultSchema =
  traceArchiveResultSchemaDefinition;
export type TraceArchiveResult = z.infer<typeof traceArchiveResultSchema>;

const traceRestoreResultSchemaDefinition = z.object({
  restored: z.number().int().nonnegative(),
});
export interface TraceRestoreResultSchema extends Named<
  typeof traceRestoreResultSchemaDefinition
> {}
export const traceRestoreResultSchema: TraceRestoreResultSchema =
  traceRestoreResultSchemaDefinition;
export type TraceRestoreResult = z.infer<typeof traceRestoreResultSchema>;

const traceErasureInputSchemaDefinition = z.object({
  projectId: z.string().min(1),
  traceIds: traceIdsSchema,
  reference: referenceSchema.optional(),
  source: z.enum(["drawer", "table"]),
});
export interface TraceErasureInputSchema extends Named<typeof traceErasureInputSchemaDefinition> {}
export const traceErasureInputSchema: TraceErasureInputSchema = traceErasureInputSchemaDefinition;
export type TraceErasureInput = z.infer<typeof traceErasureInputSchema>;

const traceErasureFiledSchemaDefinition = z.object({
  requestId: z.string(),
  traceCount: z.number().int().nonnegative(),
});
export interface TraceErasureFiledSchema extends Named<typeof traceErasureFiledSchemaDefinition> {}
export const traceErasureFiledSchema: TraceErasureFiledSchema = traceErasureFiledSchemaDefinition;
export type TraceErasureFiled = z.infer<typeof traceErasureFiledSchema>;

const tracesByUserInputSchemaDefinition = z.object({
  organizationId: z.string().min(1),
  userId: subjectUserIdSchema,
});
export interface TracesByUserInputSchema extends Named<typeof tracesByUserInputSchemaDefinition> {}
export const tracesByUserInputSchema: TracesByUserInputSchema = tracesByUserInputSchemaDefinition;
export type TracesByUserInput = z.infer<typeof tracesByUserInputSchema>;

const tracesByUserSchemaDefinition = z.object({
  total: z.number().int().nonnegative(),
  firstOccurredAt: z.number().int().nullable(),
  lastOccurredAt: z.number().int().nullable(),
  /** Every organization project the caller may remove traces from, 0 counts included. */
  projects: z.array(
    z.object({
      projectId: z.string(),
      projectName: z.string(),
      count: z.number().int().nonnegative(),
    }),
  ),
});
export interface TracesByUserSchema extends Named<typeof tracesByUserSchemaDefinition> {}
export const tracesByUserSchema: TracesByUserSchema = tracesByUserSchemaDefinition;
export type TracesByUser = z.infer<typeof tracesByUserSchema>;

const userErasureInputSchemaDefinition = z.object({
  organizationId: z.string().min(1),
  userId: subjectUserIdSchema,
  /** Narrows the request; absent means every project the caller may remove traces from. */
  projectIds: z.array(z.string().min(1)).min(1).optional(),
  reference: referenceSchema.optional(),
});
export interface UserErasureInputSchema extends Named<typeof userErasureInputSchemaDefinition> {}
export const userErasureInputSchema: UserErasureInputSchema = userErasureInputSchemaDefinition;
export type UserErasureInput = z.infer<typeof userErasureInputSchema>;

const organizationScopeInputSchemaDefinition = z.object({ organizationId: z.string().min(1) });
export interface ErasureOrganizationInputSchema extends Named<
  typeof organizationScopeInputSchemaDefinition
> {}
export const erasureOrganizationInputSchema: ErasureOrganizationInputSchema =
  organizationScopeInputSchemaDefinition;
export type ErasureOrganizationInput = z.infer<typeof erasureOrganizationInputSchema>;

const erasureRequestInputSchemaDefinition = z.object({
  organizationId: z.string().min(1),
  requestId: z.string().min(1),
});
export interface ErasureRequestInputSchema extends Named<
  typeof erasureRequestInputSchemaDefinition
> {}
export const erasureRequestInputSchema: ErasureRequestInputSchema =
  erasureRequestInputSchemaDefinition;
export type ErasureRequestInput = z.infer<typeof erasureRequestInputSchema>;

/** A retry of a failed request, counting each failed chunk and each stopped marking, else 0. */
const erasureRetryResultSchemaDefinition = z.object({
  requestId: z.string(),
  retriedChunkCount: z.number().int().nonnegative(),
});
export interface ErasureRetryResultSchema extends Named<
  typeof erasureRetryResultSchemaDefinition
> {}
export const erasureRetryResultSchema: ErasureRetryResultSchema =
  erasureRetryResultSchemaDefinition;
export type ErasureRetryResult = z.infer<typeof erasureRetryResultSchema>;

/** One row of the Data deletion history. It names the subject, never any trace content. */
const erasureRequestRowSchemaDefinition = z.object({
  id: z.string(),
  requestedAt: z.number().int(),
  requestedBy: z.object({
    id: z.string(),
    name: z.string().nullable(),
    email: z.string().nullable(),
  }),
  subject: z.object({
    kind: z.enum(traceErasureSubjectKinds),
    userId: z.string().nullable(),
    source: z.enum(traceErasureSources),
  }),
  reference: z.string().nullable(),
  /** The traces marked once marking finished; the count filing made until then. */
  traceCount: z.number().int().nonnegative(),
  /** What filing counted, kept as it was; null on a request filed before it was recorded. */
  filedTraceCount: z.number().int().nonnegative().nullable(),
  erasedTraceCount: z.number().int().nonnegative(),
  status: z.enum(traceErasureStatuses),
  progressPercent: z.number().min(0).max(100),
  finishedAt: z.number().int().nullable(),
  projects: z.array(z.object({ id: z.string(), name: z.string() })),
});
export interface ErasureRequestRowSchema extends Named<typeof erasureRequestRowSchemaDefinition> {}
export const erasureRequestRowSchema: ErasureRequestRowSchema = erasureRequestRowSchemaDefinition;
export type ErasureRequestRow = z.infer<typeof erasureRequestRowSchema>;

const erasureRequestListSchemaDefinition = z.object({
  /** Newest first. */
  requests: z.array(erasureRequestRowSchema),
});
export interface ErasureRequestListSchema extends Named<
  typeof erasureRequestListSchemaDefinition
> {}
export const erasureRequestListSchema: ErasureRequestListSchema =
  erasureRequestListSchemaDefinition;
export type ErasureRequestList = z.infer<typeof erasureRequestListSchema>;

/** What a failed entry names as its owner when marking the traces stopped, not an erase. */
export const ERASURE_MARKING_STEP = "marking";

const erasureTimelineEntrySchemaDefinition = z.object({
  at: z.number().int(),
  kind: z.enum(traceErasureTimelineKinds),
  projectId: z.string().optional(),
  /** On a failed entry: the module whose rows could not be erased, or `marking`. */
  owner: z.string().optional(),
  detail: z.string().optional(),
});
export interface ErasureTimelineEntrySchema extends Named<
  typeof erasureTimelineEntrySchemaDefinition
> {}
export const erasureTimelineEntrySchema: ErasureTimelineEntrySchema =
  erasureTimelineEntrySchemaDefinition;
export type ErasureTimelineEntry = z.infer<typeof erasureTimelineEntrySchema>;

const erasureRequestDetailSchemaDefinition = z.object({
  ...erasureRequestRowSchemaDefinition.shape,
  /** Oldest first. */
  timeline: z.array(erasureTimelineEntrySchema),
});
export interface ErasureRequestDetailSchema extends Named<
  typeof erasureRequestDetailSchemaDefinition
> {}
export const erasureRequestDetailSchema: ErasureRequestDetailSchema =
  erasureRequestDetailSchemaDefinition;
export type ErasureRequestDetail = z.infer<typeof erasureRequestDetailSchema>;

const traceRemovalStateInputSchemaDefinition = z.object({
  projectId: z.string().min(1),
  traceId: z.string().min(1),
});
export interface TraceRemovalStateInputSchema extends Named<
  typeof traceRemovalStateInputSchemaDefinition
> {}
export const traceRemovalStateInputSchema: TraceRemovalStateInputSchema =
  traceRemovalStateInputSchemaDefinition;
export type TraceRemovalStateInput = z.infer<typeof traceRemovalStateInputSchema>;

/** What a link to a trace shows once it was removed: who, when, and the erase date if archived. */
const traceRemovalStateSchemaDefinition = z.object({
  state: z.enum(traceRemovalStates),
  removedAt: z.number().int().nullable(),
  removedBy: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
  eraseAt: z.number().int().nullable(),
  requestId: z.string().nullable(),
});
export interface TraceRemovalStateSchema extends Named<typeof traceRemovalStateSchemaDefinition> {}
export const traceRemovalStateSchema: TraceRemovalStateSchema = traceRemovalStateSchemaDefinition;
export type TraceRemovalStateAnswer = z.infer<typeof traceRemovalStateSchema>;

/**
 * Facts of trace removal (ADR-217). Archive and restore sit on trace's `trace_removal` pipeline,
 * one event per chunk of traces; an erasure request is its own `trace_erasure` aggregate, tenant
 * the organization. Peer owners react to `traces_marked` and erase only their own rows (§9.1).
 */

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

/** The time from the person's first to last trace at filing: retention empties it whole. */
const filedWindowSchema = z.object({
  fromOccurredAt: z.number().int(),
  toOccurredAt: z.number().int(),
});
export type FiledWindow = z.infer<typeof filedWindowSchema>;

/** One project's traces of the person as filing counted them. */
const filedProjectSchema = z.object({
  projectId: z.string().min(1),
  traceCount: z.number().int().nonnegative(),
  window: filedWindowSchema.optional(),
  /** Distinct traces requests for the same person had marked here when filing counted. */
  markedForPerson: z.number().int().nonnegative().optional(),
});
export type FiledProject = z.infer<typeof filedProjectSchema>;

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
  /** What filing counted in each project, for marking to check against; absent before #11118. */
  filed: z.array(filedProjectSchema).optional(),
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

/**
 * Whether a failed delivery is retried; the last one records the chunk failed instead. A delete
 * the server still runs is always waited for: it spends none of the attempts.
 */
export function isErasureRetried({
  error,
  deliveryAttempt,
}: {
  error: unknown;
  /** The queue's 1-based delivery attempt; absent counts as the first. */
  deliveryAttempt?: number | undefined;
}): boolean {
  return isErasureWaiting(error) || (deliveryAttempt ?? 1) < TRACE_ERASURE_CHUNK_ATTEMPTS;
}

/** A store says so on its error, or on the cause a repository wrapped: `waiting: true`. */
function isErasureWaiting(error: unknown): boolean {
  for (let at = error, depth = 0; at instanceof Error && depth < 8; at = at.cause, depth++) {
    if ("waiting" in at && at.waiting === true) return true;
  }
  return false;
}

/** The error's message, cut to fit the failed fact; it never carries row values. */
export function traceErasureFailureReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const reason = message.trim() || "Erasing failed";
  return reason.slice(0, TRACE_ERASURE_FAILURE_REASON_MAX_LENGTH);
}

/** Who asks: the signed-in person the transport resolved. */
type Caller = { callerUserId: string };

/**
 * Archive, restore and GDPR erasure of traces (ADR-217). Project operations trust the route's
 * declared `traces:delete`; organization operations keep only the projects where the caller holds
 * it and refuse with `forbidden` when none is left.
 */
export type TraceRemovalApi = Readonly<{
  archiveTraces(input: TraceSelectionInput & Caller): Promise<TraceArchiveResult>;
  /** Refuses with `trace_deleted` when any named trace was deleted forever. */
  restoreTraces(input: TraceSelectionInput & Caller): Promise<TraceRestoreResult>;
  requestTraceErasure(input: TraceErasureInput & Caller): Promise<TraceErasureFiled>;
  listTracesByUser(input: TracesByUserInput & Caller): Promise<TracesByUser>;
  /** Refuses with `no_matching_traces` when no trace in the kept projects carries the user ID. */
  requestUserErasure(input: UserErasureInput & Caller): Promise<TraceErasureFiled>;
  /** Newest first; only requests touching a project where the caller holds `traces:delete`. */
  listErasureRequests(input: ErasureOrganizationInput & Caller): Promise<ErasureRequestList>;
  getErasureRequest(input: ErasureRequestInput & Caller): Promise<ErasureRequestDetail>;
  /** Marks a failed request's failed chunks again; a request that is not failed is left alone. */
  retryErasureRequest(input: ErasureRequestInput & Caller): Promise<ErasureRetryResult>;
  traceRemovalState(input: TraceRemovalStateInput): Promise<TraceRemovalStateAnswer>;
}>;

/** The projects asked about: one organization's, as a read over a tenant set requires. */
const removedTraceHoldersInputSchemaDefinition = z.object({
  projectIds: z.array(z.string().min(1)).min(1),
});
export interface RemovedTraceHoldersInputSchema extends Named<
  typeof removedTraceHoldersInputSchemaDefinition
> {}
export const removedTraceHoldersInputSchema: RemovedTraceHoldersInputSchema =
  removedTraceHoldersInputSchemaDefinition;
export type RemovedTraceHoldersInput = z.infer<typeof removedTraceHoldersInputSchema>;

/** The traces asked about, of one project. */
const erasedTraceIdsInputSchemaDefinition = z.object({
  projectId: z.string().min(1),
  traceIds: z.array(z.string().min(1)),
  /** Asks the removal store itself, never a remembered answer, and fails when it cannot answer. */
  strict: z.boolean().optional(),
  /** The default's answer, but a failed lookup throws, for a writer that can retry. */
  throwOnFailure: z.boolean().optional(),
});
export interface ErasedTraceIdsInputSchema extends Named<
  typeof erasedTraceIdsInputSchemaDefinition
> {}
export const erasedTraceIdsInputSchema: ErasedTraceIdsInputSchema =
  erasedTraceIdsInputSchemaDefinition;
export type ErasedTraceIdsInput = z.infer<typeof erasedTraceIdsInputSchema>;

/**
 * How long an owner waits before it erases a marked chunk: twice the time a process may still
 * believe a project has no erasure, so what it stored meanwhile is erased too (ADR-217 §9).
 */
export const TRACE_ERASURE_OWNER_DELAY_MS = 60_000;

/**
 * What another module may ask about removed traces (ADR-217 §4). Analytics asks which projects
 * hold an archived or deleted trace and answers those from the per-trace tables, except cost and
 * token sums, which read the rollup.
 */
export type TraceRemovalReadsApi = Readonly<{
  findProjectsHoldingRemovedTraces(input: RemovedTraceHoldersInput): Promise<string[]>;
  /**
   * The asked traces deleted forever, for a writer about to store something of them. Cheap for a
   * project that erased nothing, and a failed lookup answers none, so it never stops a write.
   * `throwOnFailure` throws instead; `strict` also asks the store every time.
   */
  findErasedTraceIds(input: ErasedTraceIdsInput): Promise<string[]>;
}>;

/** The one question a writer of trace rows asks trace. */
export interface ErasedTraceLookup {
  findErasedTraceIds(input: ErasedTraceIdsInput): Promise<string[]>;
}

/**
 * The items that name no trace deleted forever (ADR-217 §9), in order, for one lookup. A failed
 * lookup throws, so the write is retried instead of storing an erased trace again.
 */
export async function withoutErasedTraces<Item>({
  traces,
  projectId,
  items,
  traceIdsOf,
}: {
  traces: ErasedTraceLookup;
  projectId: string;
  items: readonly Item[];
  traceIdsOf: (item: Item) => readonly string[];
}): Promise<Item[]> {
  const traceIds = [...new Set(items.flatMap(traceIdsOf).filter((traceId) => traceId !== ""))];
  if (traceIds.length === 0) return [...items];
  const erased = new Set(
    await traces.findErasedTraceIds({ projectId, traceIds, throwOnFailure: true }),
  );
  return items.filter((item) => !traceIdsOf(item).some((traceId) => erased.has(traceId)));
}

/**
 * A pipeline's event admission for events whose data names its traces as `traceId` or `traceIds`:
 * one of an erased trace is neither stored nor projected, however late it runs.
 */
export function admitEventsOfKeptTraces(
  traces: ErasedTraceLookup,
): <Event extends { data: unknown }>(params: {
  tenantId: string;
  events: readonly Event[];
}) => Promise<Event[]> {
  return ({ tenantId, events }) =>
    withoutErasedTraces({
      traces,
      projectId: tenantId,
      items: events,
      traceIdsOf: ({ data }) => traceIdsNamedBy(data),
    });
}

function traceIdsNamedBy(data: unknown): string[] {
  if (typeof data !== "object" || data === null) return [];
  const one = "traceId" in data ? data.traceId : undefined;
  const many = "traceIds" in data && Array.isArray(data.traceIds) ? data.traceIds : [];
  return [one, ...many].filter((traceId) => typeof traceId === "string");
}

/**
 * Finished erasure requests whose traces still have rows, counted and erased again (ADR-217 §9).
 * Staff reach it through an audited ops function; no route does.
 */
export type TraceErasureRepeatInput = Readonly<{
  organizationId: string;
  /** One of the projects its requests named; every one of them when left out. */
  projectId?: string | undefined;
  /** Files the erasures again; left out or false only counts. */
  start?: boolean | undefined;
  /** Also repeats traces with no row left here: another module's rows are not counted. */
  everyTrace?: boolean | undefined;
  /** Where the previous answer stopped. */
  cursor?: string | undefined;
}>;

export type TraceErasureRepeatAnswer = Readonly<{
  /** Traces of finished requests looked at in this call. */
  checkedTraces: number;
  /** Per project, the checked traces that still have rows in trace's own tables or its events. */
  projects: { projectId: string; traces: number; rows: number }[];
  /** Per finished request, the traces a repeat erases again, and the request that repeats it. */
  requests: { requestId: string; traces: number; repeatedAs: string | null }[];
  /** Set while traces are left to check. */
  nextCursor: string | null;
}>;

export type TraceErasureRepeatApi = Readonly<{
  /** Requests still erasing, or failed, are left out: one finishes, the other has a retry. */
  repeatErasures(input: TraceErasureRepeatInput): Promise<TraceErasureRepeatAnswer>;
}>;

/** A failed erasure request as staff see it: ids, counts, module names and times (ADR-217 §9). */
export type FailedTraceErasure = Readonly<{
  requestId: string;
  requestedAt: number;
  /** Since when it waits for a retry: the first time a module, or the marking, gave up. */
  failedAt: number | null;
  /** How often it was retried before. */
  retries: number;
  traceCount: number;
  erasedTraceCount: number;
  /** The projects with a part that failed. */
  projects: {
    projectId: string;
    /** Chunks some module gave up on. */
    failedChunks: number;
    /** The modules that gave up, in name order. */
    failedOwners: string[];
    /** True when marking the project's traces stopped before the last one. */
    isMarkingStopped: boolean;
  }[];
}>;

export type FailedTraceErasureApi = Readonly<{
  /** The organization's requests that read Failed, oldest first. */
  findFailedErasures(input: { organizationId: string }): Promise<FailedTraceErasure[]>;
  /**
   * The Retry of the Data deletion page, for staff: the caller's permission is not asked. Answers
   * zero chunks when the request is not failed.
   * @throws {TraceErasureRequestNotFoundError} for a request of another organization
   */
  retryFailedErasure(
    input: ErasureRequestInput & { callerUserId: string },
  ): Promise<ErasureRetryResult>;
}>;
