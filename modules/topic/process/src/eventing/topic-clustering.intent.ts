import { defineCommand } from "@langwatch/eventing";
import {
  topicClusteringSearchAfterSchema,
  topicClusteringTopicsRecordedEventDataSchema,
} from "@langwatch/topic-contract";
import { z } from "zod";

/**
 * One key for both the event idempotencyKey and the enqueue dedup id, so a redelivered result or
 * a re-run seed collapses instead of appending again.
 */
export const recordTopicsDedupeId = (d: { tenantId: PropertyKey; dedupeKey: string }): string =>
  `${String(d.tenantId)}:topic_clustering:topics:${d.dedupeKey}`;

export const RecordTopicsCommand = defineCommand({
  commandType: "lw.obs.topic_clustering.record_topics",
  eventType: "lw.obs.topic_clustering.topics_recorded",
  eventVersion: "2026-07-20",
  aggregateType: "topic_clustering",
  schema: topicClusteringTopicsRecordedEventDataSchema,
  aggregateId: (d) => String(d.tenantId),
  // Keyed by the caller's dedupeKey (`evaluation:<id>:<topic>` / `seed:v1`).
  idempotencyKey: recordTopicsDedupeId,
  spanAttributes: (d) => ({
    "payload.mode": d.mode,
    "payload.source": d.source,
    "payload.topics_count": d.topics.length,
  }),
  makeJobId: recordTopicsDedupeId,
});

/** Outbox rows scope the intent type by process name, so the short name stays unambiguous. */
export const TOPIC_CLUSTERING_PROCESS_INTENT_TYPES = { RUN: "run" } as const;

/** A daily clustering page an earlier release queued, parsed only so it can be dropped. */
export const topicClusteringRunIntentSchema = z.object({
  runId: z.string(),
  page: z.number(),
  searchAfter: topicClusteringSearchAfterSchema.nullable(),
  window: z.object({ sinceMs: z.number().nullable(), untilMs: z.number() }).nullable().optional(),
  topicsRecorded: z.boolean().optional(),
  recordedSinceMs: z.number().optional(),
});
