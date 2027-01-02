import type { Named } from "@langwatch/module";
import { z } from "zod";

/** Evaluation's lifecycle facts, which peers react to from their own side (§9). */
export const EVALUATION_LIFECYCLE_PIPELINE_NAME = "evaluation_lifecycle" as const;
export const EVALUATION_LIFECYCLE_AGGREGATE_TYPE = "evaluation_lifecycle" as const;
export const EVALUATION_RAN_EVENT_TYPE = "lw.evaluation.ran" as const;
export const EVALUATION_LIFECYCLE_COMPLETED_EVENT_TYPE =
  "lw.evaluation.lifecycle_completed" as const;
export const EVALUATION_LIFECYCLE_EVENT_VERSION = "2026-09-30" as const;
/** Evaluation erased its rows of one chunk of traces deleted forever (ADR-217); trace folds it. */
export const EVALUATION_TRACE_ROWS_ERASED_EVENT_TYPE = "lw.evaluation.trace_rows_erased" as const;
export const EVALUATION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE =
  "lw.evaluation.trace_rows_erase_failed" as const;

/** A person ran an evaluation on a trace by hand. */
const evaluationRanEventDataSchemaDefinition = z.object({
  tenantId: z.string().min(1),
  occurredAt: z.number().int().nonnegative(),
  userId: z.string().min(1),
  projectId: z.string().min(1),
});
export interface EvaluationRanEventDataSchema extends Named<
  typeof evaluationRanEventDataSchemaDefinition
> {}
export const evaluationRanEventDataSchema: EvaluationRanEventDataSchema =
  evaluationRanEventDataSchemaDefinition;
export type EvaluationRanEventData = z.infer<typeof evaluationRanEventDataSchema>;

/** An evaluation settled (completed or reported); peers count it from their own side. */
const evaluationLifecycleCompletedEventDataSchemaDefinition = z.object({
  tenantId: z.string().min(1),
  occurredAt: z.number().int().nonnegative(),
  projectId: z.string().min(1),
  evaluationId: z.string().min(1),
  evaluatorType: z.string().nullish(),
  score: z.number().nullish(),
  passed: z.boolean().nullish(),
});
export interface EvaluationLifecycleCompletedEventDataSchema extends Named<
  typeof evaluationLifecycleCompletedEventDataSchemaDefinition
> {}
export const evaluationLifecycleCompletedEventDataSchema: EvaluationLifecycleCompletedEventDataSchema =
  evaluationLifecycleCompletedEventDataSchemaDefinition;
export type EvaluationLifecycleCompletedEventData = z.infer<
  typeof evaluationLifecycleCompletedEventDataSchema
>;

export const EVALUATION_MONITOR_ERROR_RATE_EXCEEDED_EVENT_TYPE =
  "lw.evaluation.monitor_error_rate_exceeded" as const;

/**
 * Most of an on-message monitor's runs in the last hour settled as an error; recorded once per
 * revision of the monitor (`monitorRevision` is its `updatedAt` in epoch milliseconds).
 */
const evaluationMonitorErrorRateExceededEventDataSchemaDefinition = z.object({
  tenantId: z.string().min(1),
  occurredAt: z.number().int().nonnegative(),
  projectId: z.string().min(1),
  monitorId: z.string().min(1),
  monitorRevision: z.number().int().nonnegative(),
  windowMs: z.number().int().positive(),
  runs: z.number().int().positive(),
  errors: z.number().int().nonnegative(),
  /** The most common error message, shortened and with secrets redacted. */
  topError: z.string().nullable(),
  /** That message's cause; absent when none was stored with it. */
  topCause: z.string().nullish(),
});
export interface EvaluationMonitorErrorRateExceededEventDataSchema extends Named<
  typeof evaluationMonitorErrorRateExceededEventDataSchemaDefinition
> {}
export const evaluationMonitorErrorRateExceededEventDataSchema: EvaluationMonitorErrorRateExceededEventDataSchema =
  evaluationMonitorErrorRateExceededEventDataSchemaDefinition;
export type EvaluationMonitorErrorRateExceededEventData = z.infer<
  typeof evaluationMonitorErrorRateExceededEventDataSchema
>;

export const EVALUATION_MONITOR_QUERY_REFUSED_EVENT_TYPE =
  "lw.evaluation.monitor_query_refused" as const;

/**
 * The privacy settings hid what an online evaluation's query reads on two ticks in a row;
 * recorded once per revision of the monitor (`monitorRevision` is its `updatedAt` in epoch ms).
 */
const evaluationMonitorQueryRefusedEventDataSchemaDefinition = z.object({
  tenantId: z.string().min(1),
  occurredAt: z.number().int().nonnegative(),
  projectId: z.string().min(1),
  monitorId: z.string().min(1),
  monitorRevision: z.number().int().nonnegative(),
  /** What the query reads and the project's runs may not: `input`, `output`. */
  gates: z.array(z.string().min(1)).min(1),
  /** From when on traces were not judged. */
  stoppedAt: z.number().int().nonnegative(),
});
export interface EvaluationMonitorQueryRefusedEventDataSchema extends Named<
  typeof evaluationMonitorQueryRefusedEventDataSchemaDefinition
> {}
export const evaluationMonitorQueryRefusedEventDataSchema: EvaluationMonitorQueryRefusedEventDataSchema =
  evaluationMonitorQueryRefusedEventDataSchemaDefinition;
export type EvaluationMonitorQueryRefusedEventData = z.infer<
  typeof evaluationMonitorQueryRefusedEventDataSchema
>;

export const EVALUATION_ONLINE_EVALUATION_CAPPED_EVENT_TYPE =
  "lw.evaluation.online_evaluation_capped" as const;

/**
 * An online evaluation stopped because its daily cap or a budget over it is spent (ADR-275).
 * Recorded once per monitor, UTC day, limit, monitor revision and minute; it is asked again at
 * `resumesAt`.
 */
const evaluationOnlineEvaluationCappedEventDataSchemaDefinition = z.object({
  tenantId: z.string().min(1),
  occurredAt: z.number().int().nonnegative(),
  projectId: z.string().min(1),
  monitorId: z.string().min(1),
  /** The UTC day the cap was reached, as YYYY-MM-DD. */
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** The limit that was reached: the daily cap, or the named budget's. */
  capUsd: z.number().nonnegative(),
  /** The spent budget; absent when it was the evaluation's own daily cap. */
  budget: z.object({ id: z.string().min(1), name: z.string() }).optional(),
  /** The monitor's updatedAt, in epoch milliseconds, when the cap refused the run. */
  monitorRevision: z.number().int().nonnegative(),
  spentUsd: z.number().nonnegative(),
  resumesAt: z.number().int().nonnegative(),
  /** The later end of an earlier stop that this one takes over; absent, a later end stays. */
  replacesUntil: z.number().int().nonnegative().optional(),
});
export interface EvaluationOnlineEvaluationCappedEventDataSchema extends Named<
  typeof evaluationOnlineEvaluationCappedEventDataSchemaDefinition
> {}
export const evaluationOnlineEvaluationCappedEventDataSchema: EvaluationOnlineEvaluationCappedEventDataSchema =
  evaluationOnlineEvaluationCappedEventDataSchemaDefinition;
export type EvaluationOnlineEvaluationCappedEventData = z.infer<
  typeof evaluationOnlineEvaluationCappedEventDataSchema
>;

export const EVALUATION_ONLINE_EVALUATION_RESUMED_EVENT_TYPE =
  "lw.evaluation.online_evaluation_resumed" as const;

/** A stopped online evaluation runs again before its mark ends, as when a budget is raised. */
const evaluationOnlineEvaluationResumedEventDataSchemaDefinition = z.object({
  tenantId: z.string().min(1),
  occurredAt: z.number().int().nonnegative(),
  projectId: z.string().min(1),
  monitorId: z.string().min(1),
  /** The monitor's updatedAt, in epoch milliseconds, when it was let through. */
  monitorRevision: z.number().int().nonnegative(),
  /** The mark the monitor carried then; a later stop's mark is left alone. */
  cappedUntil: z.number().int().nonnegative(),
});
export interface EvaluationOnlineEvaluationResumedEventDataSchema extends Named<
  typeof evaluationOnlineEvaluationResumedEventDataSchemaDefinition
> {}
export const evaluationOnlineEvaluationResumedEventDataSchema: EvaluationOnlineEvaluationResumedEventDataSchema =
  evaluationOnlineEvaluationResumedEventDataSchemaDefinition;
export type EvaluationOnlineEvaluationResumedEventData = z.infer<
  typeof evaluationOnlineEvaluationResumedEventDataSchema
>;

export const EVALUATION_BATCH_WINDOW_SETTLED_EVENT_TYPE =
  "lw.evaluation.batch_window_settled" as const;

/** How a batch window ended (ADR-261): all matches judged, or stopped by cap, limit or error. */
export const BATCH_WINDOW_SETTLED_STATUSES = ["judged", "capped", "limited", "failed"] as const;

/**
 * A batch-level online evaluation's window finished and its results settled: every sent item has
 * a result, or 15 minutes passed since it finished. Recorded once per evaluation and window end,
 * with the counts its results read, so a peer never reads them back (ADR-263).
 */
const evaluationBatchWindowSettledEventDataSchemaDefinition = z.object({
  tenantId: z.string().min(1),
  occurredAt: z.number().int().nonnegative(),
  projectId: z.string().min(1),
  monitorId: z.string().min(1),
  periodStartMs: z.number().int().nonnegative(),
  periodEndMs: z.number().int().nonnegative(),
  status: z.enum(BATCH_WINDOW_SETTLED_STATUSES),
  /** Why a failed window stopped, as the Results tab shows it; null otherwise. */
  error: z.string().nullable(),
  matched: z.number().int().nonnegative(),
  sent: z.number().int().nonnegative(),
  judged: z.number().int().nonnegative(),
  capped: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  /** Judged items that passed, and judged items with a pass or fail at all. */
  passed: z.number().int().nonnegative(),
  withVerdict: z.number().int().nonnegative(),
  /** Judged items with a score, and their average; null when none scored. */
  scored: z.number().int().nonnegative(),
  averageScore: z.number().nullable(),
});
export interface EvaluationBatchWindowSettledEventDataSchema extends Named<
  typeof evaluationBatchWindowSettledEventDataSchemaDefinition
> {}
export const evaluationBatchWindowSettledEventDataSchema: EvaluationBatchWindowSettledEventDataSchema =
  evaluationBatchWindowSettledEventDataSchemaDefinition;
export type EvaluationBatchWindowSettledEventData = z.infer<
  typeof evaluationBatchWindowSettledEventDataSchema
>;
