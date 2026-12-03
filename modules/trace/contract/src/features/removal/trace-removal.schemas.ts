/**
 * Wire shapes of `traceRemoval.*`: archive, restore and GDPR erasure of traces (ADR-217).
 * Spec: modules/trace/specs/trace-removal.feature
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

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

/** A retry of a failed request, counting each failed chunk and each stopped marking; 0 when none. */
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
  traceCount: z.number().int().nonnegative(),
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
