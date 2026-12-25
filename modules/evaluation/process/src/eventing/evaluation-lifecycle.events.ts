import {
  EVALUATION_BATCH_WINDOW_SETTLED_EVENT_TYPE,
  evaluationBatchWindowSettledEventDataSchema,
  EVALUATION_LIFECYCLE_COMPLETED_EVENT_TYPE,
  EVALUATION_LIFECYCLE_EVENT_VERSION,
  EVALUATION_MONITOR_ERROR_RATE_EXCEEDED_EVENT_TYPE,
  EVALUATION_MONITOR_QUERY_REFUSED_EVENT_TYPE,
  EVALUATION_ONLINE_EVALUATION_CAPPED_EVENT_TYPE,
  EVALUATION_ONLINE_EVALUATION_RESUMED_EVENT_TYPE,
  EVALUATION_RAN_EVENT_TYPE,
  EVALUATION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  EVALUATION_TRACE_ROWS_ERASED_EVENT_TYPE,
  evaluationLifecycleCompletedEventDataSchema,
  evaluationMonitorErrorRateExceededEventDataSchema,
  evaluationMonitorQueryRefusedEventDataSchema,
  evaluationOnlineEvaluationCappedEventDataSchema,
  evaluationOnlineEvaluationResumedEventDataSchema,
  evaluationRanEventDataSchema,
} from "@langwatch/evaluation-contract";
import { EventSchema } from "@langwatch/eventing";
import {
  traceRowsErasedEventDataSchema,
  traceRowsEraseFailedEventDataSchema,
} from "@langwatch/trace-contract";
import { z } from "zod";

export const RECORD_EVALUATION_RAN_COMMAND_TYPE = "lw.evaluation.record_ran" as const;
export const RECORD_EVALUATION_LIFECYCLE_COMPLETED_COMMAND_TYPE =
  "lw.evaluation.record_lifecycle_completed" as const;
export const RECORD_MONITOR_ERROR_RATE_EXCEEDED_COMMAND_TYPE =
  "lw.evaluation.record_monitor_error_rate_exceeded" as const;

export const recordEvaluationRanCommandDataSchema = evaluationRanEventDataSchema;
export type RecordEvaluationRanCommandData = z.infer<typeof recordEvaluationRanCommandDataSchema>;

export const recordEvaluationLifecycleCompletedCommandDataSchema =
  evaluationLifecycleCompletedEventDataSchema;
export type RecordEvaluationLifecycleCompletedCommandData = z.infer<
  typeof recordEvaluationLifecycleCompletedCommandDataSchema
>;

export const evaluationRanEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(EVALUATION_RAN_EVENT_TYPE),
  version: z.literal(EVALUATION_LIFECYCLE_EVENT_VERSION),
  data: evaluationRanEventDataSchema,
});
export type EvaluationRanEvent = z.infer<typeof evaluationRanEventSchema>;

export const evaluationLifecycleCompletedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(EVALUATION_LIFECYCLE_COMPLETED_EVENT_TYPE),
  version: z.literal(EVALUATION_LIFECYCLE_EVENT_VERSION),
  data: evaluationLifecycleCompletedEventDataSchema,
});
export type EvaluationLifecycleCompletedEvent = z.infer<
  typeof evaluationLifecycleCompletedEventSchema
>;

export const recordMonitorErrorRateExceededCommandDataSchema =
  evaluationMonitorErrorRateExceededEventDataSchema;
export type RecordMonitorErrorRateExceededCommandData = z.infer<
  typeof recordMonitorErrorRateExceededCommandDataSchema
>;

export const evaluationMonitorErrorRateExceededEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(EVALUATION_MONITOR_ERROR_RATE_EXCEEDED_EVENT_TYPE),
  version: z.literal(EVALUATION_LIFECYCLE_EVENT_VERSION),
  data: evaluationMonitorErrorRateExceededEventDataSchema,
});
export type EvaluationMonitorErrorRateExceededEvent = z.infer<
  typeof evaluationMonitorErrorRateExceededEventSchema
>;

export const RECORD_MONITOR_QUERY_REFUSED_COMMAND_TYPE =
  "lw.evaluation.record_monitor_query_refused" as const;
export const recordMonitorQueryRefusedCommandDataSchema =
  evaluationMonitorQueryRefusedEventDataSchema;
export type RecordMonitorQueryRefusedCommandData = z.infer<
  typeof recordMonitorQueryRefusedCommandDataSchema
>;

export const evaluationMonitorQueryRefusedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(EVALUATION_MONITOR_QUERY_REFUSED_EVENT_TYPE),
  version: z.literal(EVALUATION_LIFECYCLE_EVENT_VERSION),
  data: evaluationMonitorQueryRefusedEventDataSchema,
});
export type EvaluationMonitorQueryRefusedEvent = z.infer<
  typeof evaluationMonitorQueryRefusedEventSchema
>;

export const RECORD_ONLINE_EVALUATION_CAPPED_COMMAND_TYPE =
  "lw.evaluation.record_online_evaluation_capped" as const;
export const recordOnlineEvaluationCappedCommandDataSchema =
  evaluationOnlineEvaluationCappedEventDataSchema;
export type RecordOnlineEvaluationCappedCommandData = z.infer<
  typeof recordOnlineEvaluationCappedCommandDataSchema
>;

export const evaluationOnlineEvaluationCappedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(EVALUATION_ONLINE_EVALUATION_CAPPED_EVENT_TYPE),
  version: z.literal(EVALUATION_LIFECYCLE_EVENT_VERSION),
  data: evaluationOnlineEvaluationCappedEventDataSchema,
});
export type EvaluationOnlineEvaluationCappedEvent = z.infer<
  typeof evaluationOnlineEvaluationCappedEventSchema
>;

export const RECORD_ONLINE_EVALUATION_RESUMED_COMMAND_TYPE =
  "lw.evaluation.record_online_evaluation_resumed" as const;
export const recordOnlineEvaluationResumedCommandDataSchema =
  evaluationOnlineEvaluationResumedEventDataSchema;
export type RecordOnlineEvaluationResumedCommandData = z.infer<
  typeof recordOnlineEvaluationResumedCommandDataSchema
>;

export const evaluationOnlineEvaluationResumedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(EVALUATION_ONLINE_EVALUATION_RESUMED_EVENT_TYPE),
  version: z.literal(EVALUATION_LIFECYCLE_EVENT_VERSION),
  data: evaluationOnlineEvaluationResumedEventDataSchema,
});
export type EvaluationOnlineEvaluationResumedEvent = z.infer<
  typeof evaluationOnlineEvaluationResumedEventSchema
>;

export const RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE =
  "lw.evaluation.record_trace_rows_erased" as const;
export const recordTraceRowsErasedCommandDataSchema = z.object({
  ...traceRowsErasedEventDataSchema.shape,
  tenantId: z.string().min(1),
});
export type RecordTraceRowsErasedCommandData = z.infer<
  typeof recordTraceRowsErasedCommandDataSchema
>;

/** Evaluation erased its runs of one marked chunk of traces deleted forever (ADR-217). */
export const evaluationTraceRowsErasedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(EVALUATION_TRACE_ROWS_ERASED_EVENT_TYPE),
  version: z.literal(EVALUATION_LIFECYCLE_EVENT_VERSION),
  data: traceRowsErasedEventDataSchema,
});
export type EvaluationTraceRowsErasedEvent = z.infer<typeof evaluationTraceRowsErasedEventSchema>;

export const RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE =
  "lw.evaluation.record_trace_rows_erase_failed" as const;
export const recordTraceRowsEraseFailedCommandDataSchema = z.object({
  ...traceRowsEraseFailedEventDataSchema.shape,
  tenantId: z.string().min(1),
});
export type RecordTraceRowsEraseFailedCommandData = z.infer<
  typeof recordTraceRowsEraseFailedCommandDataSchema
>;

/** Evaluation gave up erasing its rows of one marked chunk after its retries (ADR-217). */
export const evaluationTraceRowsEraseFailedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(EVALUATION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE),
  version: z.literal(EVALUATION_LIFECYCLE_EVENT_VERSION),
  data: traceRowsEraseFailedEventDataSchema,
});
export type EvaluationTraceRowsEraseFailedEvent = z.infer<
  typeof evaluationTraceRowsEraseFailedEventSchema
>;

export const RECORD_BATCH_WINDOW_SETTLED_COMMAND_TYPE =
  "lw.evaluation.record_batch_window_settled" as const;
export const recordBatchWindowSettledCommandDataSchema =
  evaluationBatchWindowSettledEventDataSchema;
export type RecordBatchWindowSettledCommandData = z.infer<
  typeof recordBatchWindowSettledCommandDataSchema
>;

/** A batch window's results settled, with its counts (ADR-263). */
export const evaluationBatchWindowSettledEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(EVALUATION_BATCH_WINDOW_SETTLED_EVENT_TYPE),
  version: z.literal(EVALUATION_LIFECYCLE_EVENT_VERSION),
  data: evaluationBatchWindowSettledEventDataSchema,
});
export type EvaluationBatchWindowSettledEvent = z.infer<
  typeof evaluationBatchWindowSettledEventSchema
>;

export type EvaluationLifecycleEvent =
  | EvaluationBatchWindowSettledEvent
  | EvaluationRanEvent
  | EvaluationLifecycleCompletedEvent
  | EvaluationMonitorErrorRateExceededEvent
  | EvaluationMonitorQueryRefusedEvent
  | EvaluationOnlineEvaluationCappedEvent
  | EvaluationOnlineEvaluationResumedEvent
  | EvaluationTraceRowsErasedEvent
  | EvaluationTraceRowsEraseFailedEvent;
