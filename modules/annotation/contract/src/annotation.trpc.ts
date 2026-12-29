/**
 * Every `annotation.*` procedure, declared once: its name, its kind, what it
 * takes and what it answers. The server binds a permission and a handler to a
 * name declared here; the browser reads the same names and schemas as types.
 */

import { defineTrpcContract, type Named } from "@langwatch/module";
import { z } from "zod";

import { annotationQueueItemSchema } from "./annotation-queue.schemas.ts";
import {
  annotationQueueDetailSchema,
  annotationQueueItemsDeletedSchema,
  annotationQueueListEntrySchema,
  annotationQueuePendingCountSchema,
  annotationQueueRecordSchema,
  annotationWithFullUserSchema,
  annotationWithUserSummarySchema,
} from "./annotation-response.schemas.ts";
import {
  annotationOptimizedQueuesSchema,
  annotationQueueItemWithTraceSchema,
  annotationQueueWalkStepSchema,
} from "./annotation-review.schemas.ts";
import {
  annotationApiAnnotationScopeSchema,
  annotationApiByTraceIdInputSchema,
  annotationApiByTraceIdsInputSchema,
  annotationApiCreateInputSchema,
  annotationApiCreateQueueItemInputSchema,
  annotationApiDeleteQueueItemsInputSchema,
  annotationApiListAllInputSchema,
  annotationApiMarkQueueItemDoneInputSchema,
  annotationApiOptimizedQueuesInputSchema,
  annotationApiProjectScopeSchema,
  annotationApiQueueBySlugOrIdInputSchema,
  annotationApiQueueConfigurationInputSchema,
  annotationApiQueueListInputSchema,
  annotationApiQueueWalkStepInputSchema,
  annotationApiUpdateInputSchema,
} from "./annotation-trpc.schemas.ts";
import { annotationReviewSavedSchema, annotationSchema } from "./annotation.schemas.ts";

/** A badge count, for the reviewer's own work and for the Inbox. */
const annotationCountSchemaDefinition = z.object({ count: z.number() });
export interface AnnotationCountSchema extends Named<typeof annotationCountSchemaDefinition> {}
export const annotationCountSchema: AnnotationCountSchema = annotationCountSchemaDefinition;

/** What a send to a queue did: `skipped` counts trace ids that no longer resolve. */
const annotationQueuedTracesSchemaDefinition = z.object({
  created: z.number(),
  skipped: z.number(),
});
export interface AnnotationQueuedTracesSchema extends Named<
  typeof annotationQueuedTracesSchemaDefinition
> {}
export const annotationQueuedTracesSchema: AnnotationQueuedTracesSchema =
  annotationQueuedTracesSchemaDefinition;

export const annotationTrpc = defineTrpcContract("annotation")
  .mutation("create")
  .withInput(annotationApiCreateInputSchema)
  .withOutput(annotationReviewSavedSchema)

  .mutation("updateByTraceId")
  .withInput(annotationApiUpdateInputSchema)
  .withOutput(annotationReviewSavedSchema)

  /** Reads every comment on a trace unless the caller asks for trace-only comments. */
  .query("getByTraceId")
  .withInput(annotationApiByTraceIdInputSchema)
  .withOutput(annotationWithUserSummarySchema.array())

  /** Same contract as `getByTraceId`, for a page of traces. */
  .query("getByTraceIds")
  .withInput(annotationApiByTraceIdsInputSchema)
  .withOutput(annotationWithUserSummarySchema.array())

  .query("getById")
  .withInput(annotationApiAnnotationScopeSchema)
  .withOutput(annotationSchema)

  .mutation("deleteById")
  .withInput(annotationApiAnnotationScopeSchema)
  .withOutput(annotationSchema)

  /** Lists comments and their anchors for the project export. */
  .query("getAll")
  .withInput(annotationApiListAllInputSchema)
  .withOutput(annotationWithFullUserSchema.array())

  .mutation("createOrUpdateQueue")
  .withInput(annotationApiQueueConfigurationInputSchema)
  .withOutput(annotationQueueRecordSchema)

  .query("getQueues")
  .withInput(annotationApiQueueListInputSchema)
  .withOutput(annotationQueueListEntrySchema.array())

  .query("getQueueItems")
  .withInput(annotationApiProjectScopeSchema)
  .withOutput(annotationQueueItemWithTraceSchema.array())

  .query("getPendingItemsCount")
  .withInput(annotationApiProjectScopeSchema)
  .withOutput(annotationCountSchema)

  .query("getAssignedItemsCount")
  .withInput(annotationApiProjectScopeSchema)
  .withOutput(annotationCountSchema)

  .query("getQueueItemsCounts")
  .withInput(annotationApiProjectScopeSchema)
  .withOutput(annotationQueuePendingCountSchema.array())

  .mutation("createQueueItem")
  .withInput(annotationApiCreateQueueItemInputSchema)
  .withOutput(annotationQueuedTracesSchema)

  /** Removes only queue items the caller can reach. */
  .mutation("deleteQueueItems")
  .withInput(annotationApiDeleteQueueItemsInputSchema)
  .withOutput(annotationQueueItemsDeletedSchema)

  /** Marks only a queue item the caller can reach as reviewed. */
  .mutation("markQueueItemDone")
  .withInput(annotationApiMarkQueueItemDoneInputSchema)
  .withOutput(annotationQueueItemSchema)

  .query("getQueueBySlugOrId")
  .withInput(annotationApiQueueBySlugOrIdInputSchema)
  .withOutput(annotationQueueDetailSchema)

  .query("getOptimizedAnnotationQueues")
  .withInput(annotationApiOptimizedQueuesInputSchema)
  .withOutput(annotationOptimizedQueuesSchema)

  /** One step of the caller's pending queue, newest first. */
  .query("getQueueWalkStep")
  .withInput(annotationApiQueueWalkStepInputSchema)
  .withOutput(annotationQueueWalkStepSchema)
  .build();
