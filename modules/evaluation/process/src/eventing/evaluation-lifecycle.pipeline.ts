import {
  EVALUATION_LIFECYCLE_AGGREGATE_TYPE,
  EVALUATION_LIFECYCLE_PIPELINE_NAME,
} from "@langwatch/evaluation-contract";
import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type Projection,
  type RetentionPolicyResolver,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";
import {
  TRACE_ERASURE_OWNER_DELAY_MS,
  TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
  type TraceErasureTracesMarkedEventData,
  traceErasureTracesMarkedEventDataSchema,
} from "@langwatch/trace-contract";

import type { EvaluationModule } from "../app/evaluation.app.ts";
import {
  RecordBatchWindowSettledCommand,
  RecordEvaluationLifecycleCompletedCommand,
  RecordEvaluationRanCommand,
  RecordMonitorErrorRateExceededCommand,
  RecordMonitorQueryRefusedCommand,
  RecordOnlineEvaluationCappedCommand,
  RecordOnlineEvaluationResumedCommand,
  RecordTraceRowsErasedCommand,
  RecordTraceRowsEraseFailedCommand,
} from "./evaluation-lifecycle.commands.ts";
import {
  evaluationBatchWindowSettledEventSchema,
  evaluationLifecycleCompletedEventSchema,
  evaluationMonitorErrorRateExceededEventSchema,
  evaluationMonitorQueryRefusedEventSchema,
  evaluationOnlineEvaluationCappedEventSchema,
  evaluationOnlineEvaluationResumedEventSchema,
  evaluationRanEventSchema,
  evaluationTraceRowsErasedEventSchema,
  evaluationTraceRowsEraseFailedEventSchema,
  type EvaluationLifecycleEvent,
  type RecordBatchWindowSettledCommandData,
  type RecordEvaluationLifecycleCompletedCommandData,
  type RecordEvaluationRanCommandData,
  type RecordMonitorErrorRateExceededCommandData,
  type RecordMonitorQueryRefusedCommandData,
  type RecordOnlineEvaluationCappedCommandData,
  type RecordOnlineEvaluationResumedCommandData,
  type RecordTraceRowsErasedCommandData,
  type RecordTraceRowsEraseFailedCommandData,
} from "./evaluation-lifecycle.events.ts";

export type EvaluationLifecyclePipeline = StaticPipelineDefinition<
  EvaluationLifecycleEvent,
  Record<string, Projection>,
  | { name: "recordEvaluationRan"; payload: RecordEvaluationRanCommandData }
  | {
      name: "recordEvaluationLifecycleCompleted";
      payload: RecordEvaluationLifecycleCompletedCommandData;
    }
  | {
      name: "recordMonitorErrorRateExceeded";
      payload: RecordMonitorErrorRateExceededCommandData;
    }
  | { name: "recordMonitorQueryRefused"; payload: RecordMonitorQueryRefusedCommandData }
  | { name: "recordOnlineEvaluationCapped"; payload: RecordOnlineEvaluationCappedCommandData }
  | { name: "recordOnlineEvaluationResumed"; payload: RecordOnlineEvaluationResumedCommandData }
  | { name: "recordTraceRowsErased"; payload: RecordTraceRowsErasedCommandData }
  | { name: "recordTraceRowsEraseFailed"; payload: RecordTraceRowsEraseFailedCommandData }
  | { name: "recordBatchWindowSettled"; payload: RecordBatchWindowSettledCommandData }
>;

/** Erases evaluation's rows of a chunk trace marked for erasure (ADR-217), then records it. */
export type EvaluationTraceErasureHandler = (delivery: {
  marked: TraceErasureTracesMarkedEventData;
  markedEventId: string;
  deliveryAttempt?: number | undefined;
}) => Promise<void>;

/** evaluation_lifecycle: evaluation records its facts; peers react from their own side (§9). */
export function buildEvaluationLifecyclePipeline(
  retention?: RetentionPolicyResolver,
  eraseMarkedTraces?: EvaluationTraceErasureHandler,
): EvaluationLifecyclePipeline {
  const pipeline = definePipeline({
    name: EVALUATION_LIFECYCLE_PIPELINE_NAME,
    aggregate: defineAggregate({ type: EVALUATION_LIFECYCLE_AGGREGATE_TYPE }),
  })
    .withEvents([
      evaluationRanEventSchema,
      evaluationLifecycleCompletedEventSchema,
      evaluationMonitorErrorRateExceededEventSchema,
      evaluationMonitorQueryRefusedEventSchema,
      evaluationOnlineEvaluationCappedEventSchema,
      evaluationOnlineEvaluationResumedEventSchema,
      evaluationTraceRowsErasedEventSchema,
      evaluationTraceRowsEraseFailedEventSchema,
      evaluationBatchWindowSettledEventSchema,
    ])
    .withCommand("recordEvaluationRan", RecordEvaluationRanCommand)
    .withCommand("recordEvaluationLifecycleCompleted", RecordEvaluationLifecycleCompletedCommand)
    .withCommand("recordMonitorErrorRateExceeded", RecordMonitorErrorRateExceededCommand)
    .withCommand("recordMonitorQueryRefused", RecordMonitorQueryRefusedCommand)
    .withCommand("recordOnlineEvaluationCapped", RecordOnlineEvaluationCappedCommand)
    .withCommand("recordOnlineEvaluationResumed", RecordOnlineEvaluationResumedCommand)
    .withCommand("recordTraceRowsErased", RecordTraceRowsErasedCommand)
    .withCommand("recordTraceRowsEraseFailed", RecordTraceRowsEraseFailedCommand)
    .withCommand("recordBatchWindowSettled", RecordBatchWindowSettledCommand);
  if (eraseMarkedTraces) {
    // Trace's marked chunk; evaluation erases only its own rows and records its fact (§9.1).
    pipeline.withPeerSubscriber("eraseTraceRows", {
      eventType: TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
      data: traceErasureTracesMarkedEventDataSchema,
      options: { delay: TRACE_ERASURE_OWNER_DELAY_MS },
      handle: (marked, context) =>
        eraseMarkedTraces({
          marked,
          markedEventId: context.eventId,
          deliveryAttempt: context.deliveryAttempt,
        }),
    });
  }
  return (retention === undefined ? pipeline : pipeline.withRetention(retention)).build();
}

export const evaluationLifecycleEventing = defineEventingModule({
  pipeline: EVALUATION_LIFECYCLE_PIPELINE_NAME,
  build: ({ app }: EventingSetup<never, EvaluationModule>) => app.lifecyclePipeline(),
  connect: ({ app, commands }) => app.connectLifecycleCommands(commands),
});
