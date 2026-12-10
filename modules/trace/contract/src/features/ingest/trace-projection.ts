import { KSUID_LAYOUTS } from "@langwatch/ksuid";
import type { Named } from "@langwatch/module";
import { z } from "zod";

const spanInsertDataSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  traceId: z.string(),
  spanId: z.string(),
  parentSpanId: z.string().nullable(),
  parentTraceId: z.string().nullable(),
  parentIsRemote: z.boolean().nullable(),
  sampled: z.boolean(),
  startTimeUnixMs: z.number(),
  endTimeUnixMs: z.number(),
  durationMs: z.number(),
  name: z.string(),
  kind: z.number(),
  resourceAttributes: z.record(z.string(), z.unknown()),
  spanAttributes: z.record(z.string(), z.unknown()),
  statusCode: z.number().nullable(),
  statusMessage: z.string().nullable(),
  instrumentationScope: z.object({
    name: z.string(),
    version: z.string().nullable().optional(),
  }),
  events: z.array(
    z.object({
      name: z.string(),
      timeUnixMs: z.number(),
      attributes: z.record(z.string(), z.unknown()),
    }),
  ),
  links: z.array(
    z.object({
      traceId: z.string(),
      spanId: z.string(),
      attributes: z.record(z.string(), z.unknown()),
    }),
  ),
  droppedAttributesCount: z.number(),
  droppedEventsCount: z.number(),
  droppedLinksCount: z.number(),
  // Per-span cost (USD), computed at projection time via the same
  // SpanCostService the trace-summary fold uses. Null when the span has no
  // costable usage. `nonBilledCost` is the bundled portion (flat plan); billed
  // is `cost - nonBilledCost`. Mirrors `trace_summaries.TotalCost/NonBilledCost`.
  cost: z.number().nullable(),
  nonBilledCost: z.number().nullable(),
  retentionDays: z.number().optional().default(0),
});

export type SpanInsertData = z.infer<typeof spanInsertDataSchema>;

const traceSummaryDataSchemaDefinition = z.object({
  traceId: z.string(),
  spanCount: z.number(),
  totalDurationMs: z.number(),
  computedIOSchemaVersion: z.string(),
  computedInput: z.string().nullable(),
  computedOutput: z.string().nullable(),
  timeToFirstTokenMs: z.number().nullable(),
  timeToLastTokenMs: z.number().nullable(),
  tokensPerSecond: z.number().nullable(),
  containsErrorStatus: z.boolean(),
  containsOKStatus: z.boolean(),
  errorMessage: z.string().nullable(),
  models: z.array(z.string()),
  totalCost: z.number().nullable(),
  // Bundled portion of totalCost, summed per span at fold time (a span whose
  // langwatch.cost.non_billable marker is set is covered by a flat plan, not
  // billed per token). Billed = totalCost - nonBilledCost. Null for rows
  // folded before the column existed; the read layer falls back to the legacy
  // trace-level boolean for those.
  nonBilledCost: z.number().nullable(),
  // Spans whose model no price rule covers, and those models, sorted: their zero cost is
  // unknown, not free. Absent on a state folded before they were recorded, which reads as
  // "not known" rather than "fully priced".
  unpricedSpanCount: z.number().optional(),
  unpricedModels: z.array(z.string()).optional(),
  tokensEstimated: z.boolean(),
  totalPromptTokenCount: z.number().nullable(),
  totalCompletionTokenCount: z.number().nullable(),
  outputFromRootSpan: z.boolean(),
  outputSpanEndTimeMs: z.number(),
  blockedByGuardrail: z.boolean(),
  rootSpanType: z.string().nullable(),
  containsAi: z.boolean(),
  containsPrompt: z.boolean(),
  selectedPromptId: z.string().nullable(),
  selectedPromptSpanId: z.string().nullable(),
  /** Tracks the latest source span's startTimeUnixMs — internal bookkeeping
   * to disambiguate which span won the "latest" race. Not surfaced. */
  selectedPromptStartTimeMs: z.number().nullable(),
  lastUsedPromptId: z.string().nullable(),
  lastUsedPromptVersionNumber: z.number().nullable(),
  lastUsedPromptVersionId: z.string().nullable(),
  lastUsedPromptSpanId: z.string().nullable(),
  lastUsedPromptStartTimeMs: z.number().nullable(),
  topicId: z.string().nullable(),
  subTopicId: z.string().nullable(),
  annotationIds: z.array(z.string()),
  /** The tools the trace called, sorted; absent on a state folded before they were recorded. */
  toolNames: z.array(z.string()).optional(),
  /** A span set the reserved `langwatch.conversation.ended` to true. */
  conversationEnded: z.boolean().optional(),
  /** Each online evaluation's latest judged result under its slug, and when it was judged. */
  evaluations: z
    .record(z.string(), z.object({ value: z.string(), occurredAt: z.number() }))
    .optional(),
  /**
   * Stored payload size in bytes, from the MATERIALIZED `_size_bytes` column
   * (migration 00032). Read-only: MATERIALIZED columns reject inserted
   * values, so the write/upsert path leaves it undefined.
   */
  sizeBytes: z.number().optional(),
  attributes: z.record(z.string(), z.string()),
  traceName: z.string(),
  /** Root span start time for deterministic tie-breaking across multiple spans. */
  rootSpanStartTimeMs: z.number().optional(),
  /**
   * True after an explicit `ChangeTraceNameCommand` rename, so the fold
   * projection must NOT clobber `traceName` from a later root-span arrival
   * — without this latch a delayed root span would wipe out the user's edit.
   */
  traceNameUserOverridden: z.boolean().optional(),
  /**
   * True when traceName came from fallback (no real root found yet).
   * Cleared by user rename; rootMetadataFromFallback tracks metadata separately.
   */
  traceNameFromFallback: z.boolean().optional(),
  /**
   * True when metadata came from fallback (non-root span stand-in).
   * Outlives user rename, unlike traceNameFromFallback.
   */
  rootMetadataFromFallback: z.boolean().optional(),
  /**
   * Storage anchor (partition key and TTL), frozen on first contribution;
   * separate from occurredAt (span-seeded timing baseline). See ADR-071/087.
   */
  storageAnchorMs: z.number().optional(),
  /**
   * KSUID byte layout of the stored row's ProjectionId; absent reads as
   * "v1-legacy" so a row written before the column keeps its id (#9575).
   */
  idLayout: z.enum(KSUID_LAYOUTS).optional(),
  occurredAt: z.number(),
  createdAt: z.number(),
  updatedAt: z.number(),
  LastEventOccurredAt: z.number(),
  // Set at read time when computed input/output/error were teaser-redacted
  // by the plan's visibility window (never persisted).
  redactedByVisibilityWindow: z.boolean().optional(),
});
export interface TraceSummaryDataSchema extends Named<typeof traceSummaryDataSchemaDefinition> {}
export const traceSummaryDataSchema: TraceSummaryDataSchema = traceSummaryDataSchemaDefinition;

export type TraceSummaryData = z.infer<typeof traceSummaryDataSchema>;

/** A summary as read: the fold plus the project it came from (an aggregate's member, ADR-177). */
const traceSummaryReadSchemaDefinition = z.object({
  ...traceSummaryDataSchema.shape,
  tenantId: z.string(),
});
export interface TraceSummaryReadSchema extends Named<typeof traceSummaryReadSchemaDefinition> {}
export const traceSummaryReadSchema: TraceSummaryReadSchema = traceSummaryReadSchemaDefinition;
