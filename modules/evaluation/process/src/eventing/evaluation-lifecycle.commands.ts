import {
  EVALUATION_BATCH_WINDOW_SETTLED_EVENT_TYPE,
  EVALUATION_LIFECYCLE_AGGREGATE_TYPE,
  EVALUATION_LIFECYCLE_COMPLETED_EVENT_TYPE,
  EVALUATION_LIFECYCLE_EVENT_VERSION,
  EVALUATION_MONITOR_ERROR_RATE_EXCEEDED_EVENT_TYPE,
  EVALUATION_MONITOR_QUERY_REFUSED_EVENT_TYPE,
  EVALUATION_ONLINE_EVALUATION_CAPPED_EVENT_TYPE,
  EVALUATION_ONLINE_EVALUATION_RESUMED_EVENT_TYPE,
  EVALUATION_RAN_EVENT_TYPE,
  EVALUATION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  EVALUATION_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/evaluation-contract";
import type { Command, CommandHandler } from "@langwatch/eventing";
import { createTenantId, defineCommandSchema, EventUtils } from "@langwatch/eventing";

import {
  RECORD_EVALUATION_LIFECYCLE_COMPLETED_COMMAND_TYPE,
  RECORD_EVALUATION_RAN_COMMAND_TYPE,
  RECORD_MONITOR_ERROR_RATE_EXCEEDED_COMMAND_TYPE,
  RECORD_MONITOR_QUERY_REFUSED_COMMAND_TYPE,
  RECORD_BATCH_WINDOW_SETTLED_COMMAND_TYPE,
  RECORD_ONLINE_EVALUATION_CAPPED_COMMAND_TYPE,
  RECORD_ONLINE_EVALUATION_RESUMED_COMMAND_TYPE,
  RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE,
  type EvaluationBatchWindowSettledEvent,
  type RecordBatchWindowSettledCommandData,
  recordBatchWindowSettledCommandDataSchema,
  RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE,
  type EvaluationTraceRowsEraseFailedEvent,
  type RecordTraceRowsEraseFailedCommandData,
  recordTraceRowsEraseFailedCommandDataSchema,
  type EvaluationTraceRowsErasedEvent,
  type RecordTraceRowsErasedCommandData,
  recordTraceRowsErasedCommandDataSchema,
  type EvaluationLifecycleCompletedEvent,
  type EvaluationMonitorErrorRateExceededEvent,
  type EvaluationMonitorQueryRefusedEvent,
  type EvaluationOnlineEvaluationCappedEvent,
  type EvaluationOnlineEvaluationResumedEvent,
  type EvaluationRanEvent,
  type RecordEvaluationLifecycleCompletedCommandData,
  type RecordEvaluationRanCommandData,
  type RecordMonitorErrorRateExceededCommandData,
  type RecordMonitorQueryRefusedCommandData,
  type RecordOnlineEvaluationCappedCommandData,
  type RecordOnlineEvaluationResumedCommandData,
  recordEvaluationLifecycleCompletedCommandDataSchema,
  recordEvaluationRanCommandDataSchema,
  recordMonitorErrorRateExceededCommandDataSchema,
  recordMonitorQueryRefusedCommandDataSchema,
  recordOnlineEvaluationCappedCommandDataSchema,
  recordOnlineEvaluationResumedCommandDataSchema,
} from "./evaluation-lifecycle.events.ts";

/**
 * Records that a person ran an evaluation by hand; the same send twice is one event. Keyed by the
 * run (its person and instant), never the project, so one project's runs never queue in a line.
 */
export class RecordEvaluationRanCommand implements CommandHandler<
  Command<RecordEvaluationRanCommandData>,
  EvaluationRanEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_EVALUATION_RAN_COMMAND_TYPE,
    recordEvaluationRanCommandDataSchema,
    "Record that a person ran an evaluation",
  );

  handle(command: Command<RecordEvaluationRanCommandData>): EvaluationRanEvent[] {
    const data = command.data;
    return [
      EventUtils.createEvent<EvaluationRanEvent>({
        aggregateType: EVALUATION_LIFECYCLE_AGGREGATE_TYPE,
        aggregateId: RecordEvaluationRanCommand.getAggregateId(data),
        tenantId: createTenantId(command.tenantId),
        type: EVALUATION_RAN_EVENT_TYPE,
        version: EVALUATION_LIFECYCLE_EVENT_VERSION,
        data,
        metadata: {},
        occurredAt: data.occurredAt,
        idempotencyKey: `${data.tenantId}:${data.userId}:ran:${data.occurredAt}`,
      }),
    ];
  }

  static getAggregateId(payload: RecordEvaluationRanCommandData): string {
    return `${payload.userId}:${payload.occurredAt}`;
  }
}

/**
 * Records that an evaluation settled; one event per evaluation, however often it is sent. Keyed
 * by the evaluation, never its project: a project key queued every settled evaluation behind the
 * one before it, so one busy project held its whole backlog in a single group.
 */
export class RecordEvaluationLifecycleCompletedCommand implements CommandHandler<
  Command<RecordEvaluationLifecycleCompletedCommandData>,
  EvaluationLifecycleCompletedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_EVALUATION_LIFECYCLE_COMPLETED_COMMAND_TYPE,
    recordEvaluationLifecycleCompletedCommandDataSchema,
    "Record that an evaluation settled",
  );

  handle(
    command: Command<RecordEvaluationLifecycleCompletedCommandData>,
  ): EvaluationLifecycleCompletedEvent[] {
    const data = command.data;
    return [
      EventUtils.createEvent<EvaluationLifecycleCompletedEvent>({
        aggregateType: EVALUATION_LIFECYCLE_AGGREGATE_TYPE,
        aggregateId: RecordEvaluationLifecycleCompletedCommand.getAggregateId(data),
        tenantId: createTenantId(command.tenantId),
        type: EVALUATION_LIFECYCLE_COMPLETED_EVENT_TYPE,
        version: EVALUATION_LIFECYCLE_EVENT_VERSION,
        data,
        metadata: {},
        occurredAt: data.occurredAt,
        idempotencyKey: `${data.tenantId}:${data.evaluationId}:lifecycle_completed`,
      }),
    ];
  }

  static getAggregateId(payload: RecordEvaluationLifecycleCompletedCommandData): string {
    return payload.evaluationId;
  }
}

/**
 * Records that most of a monitor's recent runs errored; one event per monitor revision, however
 * often it is sent. Keyed by the monitor and its revision, so one project's monitors never queue
 * behind each other.
 */
export class RecordMonitorErrorRateExceededCommand implements CommandHandler<
  Command<RecordMonitorErrorRateExceededCommandData>,
  EvaluationMonitorErrorRateExceededEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_MONITOR_ERROR_RATE_EXCEEDED_COMMAND_TYPE,
    recordMonitorErrorRateExceededCommandDataSchema,
    "Record that most of a monitor's recent runs errored",
  );

  handle(
    command: Command<RecordMonitorErrorRateExceededCommandData>,
  ): EvaluationMonitorErrorRateExceededEvent[] {
    const data = command.data;
    return [
      EventUtils.createEvent<EvaluationMonitorErrorRateExceededEvent>({
        aggregateType: EVALUATION_LIFECYCLE_AGGREGATE_TYPE,
        aggregateId: RecordMonitorErrorRateExceededCommand.getAggregateId(data),
        tenantId: createTenantId(command.tenantId),
        type: EVALUATION_MONITOR_ERROR_RATE_EXCEEDED_EVENT_TYPE,
        version: EVALUATION_LIFECYCLE_EVENT_VERSION,
        data,
        metadata: {},
        occurredAt: data.occurredAt,
        idempotencyKey: `${data.tenantId}:${RecordMonitorErrorRateExceededCommand.getAggregateId(data)}:error_rate_exceeded`,
      }),
    ];
  }

  static getAggregateId(payload: RecordMonitorErrorRateExceededCommandData): string {
    return `monitor:${payload.monitorId}:${payload.monitorRevision}`;
  }
}

/**
 * Records that the privacy settings hide what a monitor's query reads; one event per monitor
 * revision, however often it is sent. Keyed by the monitor and its revision.
 */
export class RecordMonitorQueryRefusedCommand implements CommandHandler<
  Command<RecordMonitorQueryRefusedCommandData>,
  EvaluationMonitorQueryRefusedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_MONITOR_QUERY_REFUSED_COMMAND_TYPE,
    recordMonitorQueryRefusedCommandDataSchema,
    "Record that the privacy settings hide what a monitor's query reads",
  );

  handle(
    command: Command<RecordMonitorQueryRefusedCommandData>,
  ): EvaluationMonitorQueryRefusedEvent[] {
    const data = command.data;
    const aggregateId = RecordMonitorQueryRefusedCommand.getAggregateId(data);
    return [
      EventUtils.createEvent<EvaluationMonitorQueryRefusedEvent>({
        aggregateType: EVALUATION_LIFECYCLE_AGGREGATE_TYPE,
        aggregateId,
        tenantId: createTenantId(command.tenantId),
        type: EVALUATION_MONITOR_QUERY_REFUSED_EVENT_TYPE,
        version: EVALUATION_LIFECYCLE_EVENT_VERSION,
        data,
        metadata: {},
        occurredAt: data.occurredAt,
        idempotencyKey: `${data.tenantId}:${aggregateId}:query_refused`,
      }),
    ];
  }

  static getAggregateId(payload: RecordMonitorQueryRefusedCommandData): string {
    return `monitor:${payload.monitorId}:${payload.monitorRevision}`;
  }
}

/**
 * Records that an online evaluation was stopped; one event per monitor, UTC day, limit, revision
 * and minute, however often it is sent (ADR-275), and one more when it takes over a later stop.
 * Keyed by the monitor and day.
 */
export class RecordOnlineEvaluationCappedCommand implements CommandHandler<
  Command<RecordOnlineEvaluationCappedCommandData>,
  EvaluationOnlineEvaluationCappedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_ONLINE_EVALUATION_CAPPED_COMMAND_TYPE,
    recordOnlineEvaluationCappedCommandDataSchema,
    "Record that an online evaluation was stopped by its daily cap or a budget",
  );

  handle(
    command: Command<RecordOnlineEvaluationCappedCommandData>,
  ): EvaluationOnlineEvaluationCappedEvent[] {
    const data = command.data;
    const aggregateId = RecordOnlineEvaluationCappedCommand.getAggregateId(data);
    const minute = Math.floor(data.occurredAt / 60_000);
    const limit = data.budget ? `${data.budget.id}:${data.capUsd}` : `${data.capUsd}`;
    const replaced = data.replacesUntil === undefined ? "" : `:${data.replacesUntil}`;
    return [
      EventUtils.createEvent<EvaluationOnlineEvaluationCappedEvent>({
        aggregateType: EVALUATION_LIFECYCLE_AGGREGATE_TYPE,
        aggregateId,
        tenantId: createTenantId(command.tenantId),
        type: EVALUATION_ONLINE_EVALUATION_CAPPED_EVENT_TYPE,
        version: EVALUATION_LIFECYCLE_EVENT_VERSION,
        data,
        metadata: {},
        occurredAt: data.occurredAt,
        idempotencyKey: `${data.tenantId}:${aggregateId}:${limit}:${data.monitorRevision}:${minute}${replaced}:capped`,
      }),
    ];
  }

  static getAggregateId(payload: RecordOnlineEvaluationCappedCommandData): string {
    return `monitor:${payload.monitorId}:${payload.day}`;
  }
}

/**
 * Records that a stopped online evaluation was let through again (ADR-275). Keyed by the monitor
 * and the mark it carried; several processes may each record it, and clearing twice is harmless.
 */
export class RecordOnlineEvaluationResumedCommand implements CommandHandler<
  Command<RecordOnlineEvaluationResumedCommandData>,
  EvaluationOnlineEvaluationResumedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_ONLINE_EVALUATION_RESUMED_COMMAND_TYPE,
    recordOnlineEvaluationResumedCommandDataSchema,
    "Record that a stopped online evaluation runs again",
  );

  handle(
    command: Command<RecordOnlineEvaluationResumedCommandData>,
  ): EvaluationOnlineEvaluationResumedEvent[] {
    const data = command.data;
    const aggregateId = RecordOnlineEvaluationResumedCommand.getAggregateId(data);
    return [
      EventUtils.createEvent<EvaluationOnlineEvaluationResumedEvent>({
        aggregateType: EVALUATION_LIFECYCLE_AGGREGATE_TYPE,
        aggregateId,
        tenantId: createTenantId(command.tenantId),
        type: EVALUATION_ONLINE_EVALUATION_RESUMED_EVENT_TYPE,
        version: EVALUATION_LIFECYCLE_EVENT_VERSION,
        data,
        metadata: {},
        occurredAt: data.occurredAt,
        idempotencyKey: `${data.tenantId}:${aggregateId}:${data.occurredAt}:resumed`,
      }),
    ];
  }

  static getAggregateId(payload: RecordOnlineEvaluationResumedCommandData): string {
    return `monitor:${payload.monitorId}:${payload.cappedUntil}`;
  }
}

/**
 * Records that a batch window's results settled; one event per evaluation and window end, however
 * often it is sent (ADR-263). Keyed by the evaluation, so its windows queue in order.
 */
export class RecordBatchWindowSettledCommand implements CommandHandler<
  Command<RecordBatchWindowSettledCommandData>,
  EvaluationBatchWindowSettledEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_BATCH_WINDOW_SETTLED_COMMAND_TYPE,
    recordBatchWindowSettledCommandDataSchema,
    "Record that a batch window of an online evaluation settled",
  );

  handle(
    command: Command<RecordBatchWindowSettledCommandData>,
  ): EvaluationBatchWindowSettledEvent[] {
    const data = command.data;
    const aggregateId = RecordBatchWindowSettledCommand.getAggregateId(data);
    return [
      EventUtils.createEvent<EvaluationBatchWindowSettledEvent>({
        aggregateType: EVALUATION_LIFECYCLE_AGGREGATE_TYPE,
        aggregateId,
        tenantId: createTenantId(command.tenantId),
        type: EVALUATION_BATCH_WINDOW_SETTLED_EVENT_TYPE,
        version: EVALUATION_LIFECYCLE_EVENT_VERSION,
        data,
        metadata: {},
        occurredAt: data.occurredAt,
        idempotencyKey: `${data.tenantId}:${aggregateId}:${data.periodEndMs}:batch_settled`,
      }),
    ];
  }

  static getAggregateId(payload: RecordBatchWindowSettledCommandData): string {
    return `monitor:${payload.monitorId}:batches`;
  }
}

/**
 * Records that evaluation erased its runs of one marked chunk (ADR-217); a redelivery is one
 * event. Keyed by the request, tenant the project; trace folds it as evaluation's progress.
 */
export class RecordTraceRowsErasedCommand implements CommandHandler<
  Command<RecordTraceRowsErasedCommandData>,
  EvaluationTraceRowsErasedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE,
    recordTraceRowsErasedCommandDataSchema,
    "Record that evaluation erased its runs of a chunk of traces deleted forever",
  );

  handle(command: Command<RecordTraceRowsErasedCommandData>): EvaluationTraceRowsErasedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<EvaluationTraceRowsErasedEvent>({
        aggregateType: EVALUATION_LIFECYCLE_AGGREGATE_TYPE,
        aggregateId: RecordTraceRowsErasedCommand.getAggregateId(command.data),
        tenantId: createTenantId(command.tenantId),
        type: EVALUATION_TRACE_ROWS_ERASED_EVENT_TYPE,
        version: EVALUATION_LIFECYCLE_EVENT_VERSION,
        data,
        metadata: {},
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunkIndex}:evaluation:trace_rows_erased`,
      }),
    ];
  }

  static getAggregateId(payload: RecordTraceRowsErasedCommandData): string {
    return payload.requestId;
  }
}

/**
 * Records that evaluation gave up erasing its runs of one marked chunk; keyed by the marked event,
 * so a chunk marked again by a retry and failing again records again. Trace folds it as failed.
 */
export class RecordTraceRowsEraseFailedCommand implements CommandHandler<
  Command<RecordTraceRowsEraseFailedCommandData>,
  EvaluationTraceRowsEraseFailedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE,
    recordTraceRowsEraseFailedCommandDataSchema,
    "Record that evaluation gave up erasing its runs of a chunk of traces deleted forever",
  );

  handle(
    command: Command<RecordTraceRowsEraseFailedCommandData>,
  ): EvaluationTraceRowsEraseFailedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<EvaluationTraceRowsEraseFailedEvent>({
        aggregateType: EVALUATION_LIFECYCLE_AGGREGATE_TYPE,
        aggregateId: RecordTraceRowsEraseFailedCommand.getAggregateId(command.data),
        tenantId: createTenantId(command.tenantId),
        type: EVALUATION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
        version: EVALUATION_LIFECYCLE_EVENT_VERSION,
        data,
        metadata: {},
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunkIndex}:evaluation:trace_rows_erase_failed:${data.markedEventId}`,
      }),
    ];
  }

  static getAggregateId(payload: RecordTraceRowsEraseFailedCommandData): string {
    return payload.requestId;
  }
}
