import type { Command, CommandHandler, PriorEventsRead } from "@langwatch/eventing";
import { createTenantId, defineCommandSchema, EventUtils } from "@langwatch/eventing";
import {
  TRACE_ARCHIVED_EVENT_TYPE,
  TRACE_ERASURE_COMPLETED_EVENT_TYPE,
  TRACE_ERASURE_ERASING_STARTED_EVENT_TYPE,
  TRACE_ERASURE_FAILED_EVENT_TYPE,
  TRACE_ERASURE_MARKING_FAILED_EVENT_TYPE,
  TRACE_ERASURE_MARKING_FINISHED_EVENT_TYPE,
  TRACE_ERASURE_REQUESTED_EVENT_TYPE,
  TRACE_ERASURE_RETRIED_EVENT_TYPE,
  TRACE_ERASURE_TRACES_ERASED_EVENT_TYPE,
  TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
  TRACE_RESTORED_EVENT_TYPE,
} from "@langwatch/trace-contract";

import {
  COMPLETE_TRACE_ERASURE_COMMAND_TYPE,
  type CompleteTraceErasureCommandData,
  completeTraceErasureCommandDataSchema,
  FINISH_ERASURE_MARKING_COMMAND_TYPE,
  type FinishErasureMarkingCommandData,
  finishErasureMarkingCommandDataSchema,
  MARK_ERASURE_TRACES_COMMAND_TYPE,
  type MarkErasureTracesCommandData,
  markErasureTracesCommandDataSchema,
  RECORD_ERASING_STARTED_COMMAND_TYPE,
  RECORD_ERASURE_FAILED_COMMAND_TYPE,
  RECORD_MARKING_FAILED_COMMAND_TYPE,
  RECORD_TRACES_ARCHIVED_COMMAND_TYPE,
  RECORD_TRACES_ERASED_COMMAND_TYPE,
  RECORD_TRACES_RESTORED_COMMAND_TYPE,
  type RecordErasingStartedCommandData,
  recordErasingStartedCommandDataSchema,
  type RecordErasureFailedCommandData,
  recordErasureFailedCommandDataSchema,
  type RecordMarkingFailedCommandData,
  recordMarkingFailedCommandDataSchema,
  type RecordTracesArchivedCommandData,
  recordTracesArchivedCommandDataSchema,
  type RecordTracesErasedCommandData,
  recordTracesErasedCommandDataSchema,
  type RecordTracesRestoredCommandData,
  recordTracesRestoredCommandDataSchema,
  REQUEST_TRACE_ERASURE_COMMAND_TYPE,
  type RequestTraceErasureCommandData,
  requestTraceErasureCommandDataSchema,
  RETRY_TRACE_ERASURE_COMMAND_TYPE,
  type RetryTraceErasureCommandData,
  retryTraceErasureCommandDataSchema,
  TRACE_ERASURE_AGGREGATE_TYPE,
  TRACE_REMOVAL_AGGREGATE_TYPE,
  TRACE_REMOVAL_EVENT_VERSION,
  type TraceArchivedEvent,
  type TraceErasureCompletedEvent,
  type TraceErasureErasingStartedEvent,
  type TraceErasureFailedEvent,
  type TraceErasureMarkingFailedEvent,
  type TraceErasureMarkingFinishedEvent,
  type TraceErasureRequestedEvent,
  type TraceErasureRetriedEvent,
  type TraceErasureTracesErasedEvent,
  type TraceErasureTracesMarkedEvent,
  traceErasureTracesMarkedEventSchema,
  type TraceRestoredEvent,
} from "./trace-removal.events.ts";

/** Records a chunk of archived traces; the batch id keys the event, so a resend appends nothing. */
export class RecordTracesArchivedCommand implements CommandHandler<
  Command<RecordTracesArchivedCommandData>,
  TraceArchivedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACES_ARCHIVED_COMMAND_TYPE,
    recordTracesArchivedCommandDataSchema,
    "Record that a project admin archived a chunk of traces",
  );

  handle(command: Command<RecordTracesArchivedCommandData>): TraceArchivedEvent[] {
    const { tenantId: _tenantId, removalId, actedAt, ...data } = command.data;
    return [
      EventUtils.createEvent<TraceArchivedEvent>({
        aggregateType: TRACE_REMOVAL_AGGREGATE_TYPE,
        aggregateId: removalId,
        tenantId: createTenantId(command.tenantId),
        type: TRACE_ARCHIVED_EVENT_TYPE,
        version: TRACE_REMOVAL_EVENT_VERSION,
        data,
        occurredAt: actedAt,
        idempotencyKey: `${removalId}:archived`,
      }),
    ];
  }

  static getAggregateId(payload: RecordTracesArchivedCommandData): string {
    return payload.removalId;
  }
}

export class RecordTracesRestoredCommand implements CommandHandler<
  Command<RecordTracesRestoredCommandData>,
  TraceRestoredEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACES_RESTORED_COMMAND_TYPE,
    recordTracesRestoredCommandDataSchema,
    "Record that a project admin restored a chunk of archived traces",
  );

  handle(command: Command<RecordTracesRestoredCommandData>): TraceRestoredEvent[] {
    const { tenantId: _tenantId, removalId, actedAt, ...data } = command.data;
    return [
      EventUtils.createEvent<TraceRestoredEvent>({
        aggregateType: TRACE_REMOVAL_AGGREGATE_TYPE,
        aggregateId: removalId,
        tenantId: createTenantId(command.tenantId),
        type: TRACE_RESTORED_EVENT_TYPE,
        version: TRACE_REMOVAL_EVENT_VERSION,
        data,
        occurredAt: actedAt,
        idempotencyKey: `${removalId}:restored`,
      }),
    ];
  }

  static getAggregateId(payload: RecordTracesRestoredCommandData): string {
    return payload.removalId;
  }
}

/**
 * Files the erasure record: who asked, for whom and where. Tenant is the organization. Selected
 * traces are marked in the same commit; a person's are marked by the worker from this event.
 */
export class RequestTraceErasureCommand implements CommandHandler<
  Command<RequestTraceErasureCommandData>,
  TraceErasureRequestedEvent | TraceErasureTracesMarkedEvent
> {
  static readonly schema = defineCommandSchema(
    REQUEST_TRACE_ERASURE_COMMAND_TYPE,
    requestTraceErasureCommandDataSchema,
    "File a GDPR erasure request for traces",
  );

  handle(
    command: Command<RequestTraceErasureCommandData>,
  ): (TraceErasureRequestedEvent | TraceErasureTracesMarkedEvent)[] {
    const { tenantId: _tenantId, selected, ...data } = command.data;
    const { requestId, organizationId, requestedByUserId } = data;
    const tenantId = createTenantId(command.tenantId);
    const requested = EventUtils.createEvent<TraceErasureRequestedEvent>({
      aggregateType: TRACE_ERASURE_AGGREGATE_TYPE,
      aggregateId: requestId,
      tenantId,
      type: TRACE_ERASURE_REQUESTED_EVENT_TYPE,
      version: TRACE_REMOVAL_EVENT_VERSION,
      data,
      idempotencyKey: `${requestId}:requested`,
    });
    const marked = selected.map((chunk) =>
      EventUtils.createEvent<TraceErasureTracesMarkedEvent>({
        aggregateType: TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: requestId,
        tenantId,
        type: TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
        version: TRACE_REMOVAL_EVENT_VERSION,
        data: { requestId, organizationId, requestedByUserId, ...chunk },
        idempotencyKey: `${requestId}:${chunk.projectId}:${chunk.chunk.index}:marked`,
      }),
    );
    return [requested, ...marked];
  }

  static getAggregateId(payload: RequestTraceErasureCommandData): string {
    return payload.requestId;
  }
}

/**
 * Hides one page of a person's traces; every owner then erases its rows of them. Keyed by its
 * place, so a step that runs twice marks the page once.
 */
export class MarkErasureTracesCommand implements CommandHandler<
  Command<MarkErasureTracesCommandData>,
  TraceErasureTracesMarkedEvent
> {
  static readonly schema = defineCommandSchema(
    MARK_ERASURE_TRACES_COMMAND_TYPE,
    markErasureTracesCommandDataSchema,
    "Mark a chunk of traces for erasure",
  );

  handle(command: Command<MarkErasureTracesCommandData>): TraceErasureTracesMarkedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<TraceErasureTracesMarkedEvent>({
        aggregateType: TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
        version: TRACE_REMOVAL_EVENT_VERSION,
        data,
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunk.index}:marked`,
      }),
    ];
  }

  static getAggregateId(payload: MarkErasureTracesCommandData): string {
    return payload.requestId;
  }
}

export class RecordErasingStartedCommand implements CommandHandler<
  Command<RecordErasingStartedCommandData>,
  TraceErasureErasingStartedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_ERASING_STARTED_COMMAND_TYPE,
    recordErasingStartedCommandDataSchema,
    "Record that an owner started erasing a request's traces in a project",
  );

  handle(command: Command<RecordErasingStartedCommandData>): TraceErasureErasingStartedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<TraceErasureErasingStartedEvent>({
        aggregateType: TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: TRACE_ERASURE_ERASING_STARTED_EVENT_TYPE,
        version: TRACE_REMOVAL_EVENT_VERSION,
        data,
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.owner}:erasing_started`,
      }),
    ];
  }

  static getAggregateId(payload: RecordErasingStartedCommandData): string {
    return payload.requestId;
  }
}

export class RecordTracesErasedCommand implements CommandHandler<
  Command<RecordTracesErasedCommandData>,
  TraceErasureTracesErasedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACES_ERASED_COMMAND_TYPE,
    recordTracesErasedCommandDataSchema,
    "Record that an owner erased its rows of one marked chunk",
  );

  handle(command: Command<RecordTracesErasedCommandData>): TraceErasureTracesErasedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<TraceErasureTracesErasedEvent>({
        aggregateType: TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: TRACE_ERASURE_TRACES_ERASED_EVENT_TYPE,
        version: TRACE_REMOVAL_EVENT_VERSION,
        data,
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.owner}:${data.chunkIndex}:erased`,
      }),
    ];
  }

  static getAggregateId(payload: RecordTracesErasedCommandData): string {
    return payload.requestId;
  }
}

export class CompleteTraceErasureCommand implements CommandHandler<
  Command<CompleteTraceErasureCommandData>,
  TraceErasureCompletedEvent
> {
  static readonly schema = defineCommandSchema(
    COMPLETE_TRACE_ERASURE_COMMAND_TYPE,
    completeTraceErasureCommandDataSchema,
    "Record that every owner erased every trace of a request",
  );

  handle(command: Command<CompleteTraceErasureCommandData>): TraceErasureCompletedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<TraceErasureCompletedEvent>({
        aggregateType: TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: TRACE_ERASURE_COMPLETED_EVENT_TYPE,
        version: TRACE_REMOVAL_EVENT_VERSION,
        data,
        idempotencyKey: `${data.requestId}:completed`,
      }),
    ];
  }

  static getAggregateId(payload: CompleteTraceErasureCommandData): string {
    return payload.requestId;
  }
}

/** An owner gave up on one marked chunk; keyed by the marking, so each marking fails once. */
export class RecordErasureFailedCommand implements CommandHandler<
  Command<RecordErasureFailedCommandData>,
  TraceErasureFailedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_ERASURE_FAILED_COMMAND_TYPE,
    recordErasureFailedCommandDataSchema,
    "Record that an owner gave up erasing one marked chunk after its retries",
  );

  handle(command: Command<RecordErasureFailedCommandData>): TraceErasureFailedEvent[] {
    const { tenantId: _tenantId, markedEventId, ...data } = command.data;
    return [
      EventUtils.createEvent<TraceErasureFailedEvent>({
        aggregateType: TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: TRACE_ERASURE_FAILED_EVENT_TYPE,
        version: TRACE_REMOVAL_EVENT_VERSION,
        data,
        idempotencyKey: `${data.requestId}:${data.owner}:${markedEventId}:failed`,
      }),
    ];
  }

  static getAggregateId(payload: RecordErasureFailedCommandData): string {
    return payload.requestId;
  }
}

/**
 * Records the retry and marks each failed chunk again in one commit; every owner reacts to the new
 * marking as to the first, with the date its traces start from as marked before. Keyed by the retry
 * number, so a repeated retry appends nothing.
 */
export class RetryTraceErasureCommand implements CommandHandler<
  Command<RetryTraceErasureCommandData>,
  TraceErasureRetriedEvent | TraceErasureTracesMarkedEvent
> {
  static readonly schema = defineCommandSchema(
    RETRY_TRACE_ERASURE_COMMAND_TYPE,
    retryTraceErasureCommandDataSchema,
    "Retry a failed GDPR erasure request by marking its failed chunks again",
  );

  constructor(private readonly deps: { priorEvents: PriorEventsRead }) {}

  async handle(
    command: Command<RetryTraceErasureCommandData>,
  ): Promise<(TraceErasureRetriedEvent | TraceErasureTracesMarkedEvent)[]> {
    const { requestId, organizationId, requestedByUserId, retriedByUserId, retry } = command.data;
    const { chunks, markings } = command.data;
    const tenantId = createTenantId(command.tenantId);
    const markedBefore = await this.deps.priorEvents({
      tenantId: command.tenantId,
      aggregateId: requestId,
      accepts: isTracesMarkedEvent,
    });
    const retried = EventUtils.createEvent<TraceErasureRetriedEvent>({
      aggregateType: TRACE_ERASURE_AGGREGATE_TYPE,
      aggregateId: requestId,
      tenantId,
      type: TRACE_ERASURE_RETRIED_EVENT_TYPE,
      version: TRACE_REMOVAL_EVENT_VERSION,
      data: {
        requestId,
        retriedByUserId,
        retry,
        chunks: chunks.map((chunk) => ({
          projectId: chunk.projectId,
          chunkIndex: chunk.chunk.index,
        })),
        ...(markings && { markings }),
      },
      idempotencyKey: `${requestId}:retried:${retry}`,
    });
    const marked = chunks.map((chunk) =>
      EventUtils.createEvent<TraceErasureTracesMarkedEvent>({
        aggregateType: TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: requestId,
        tenantId,
        type: TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
        version: TRACE_REMOVAL_EVENT_VERSION,
        data: {
          requestId,
          organizationId,
          requestedByUserId,
          ...chunk,
          ...markedFloorOf({ markedBefore, projectId: chunk.projectId, index: chunk.chunk.index }),
        },
        idempotencyKey: `${requestId}:${chunk.projectId}:${chunk.chunk.index}:marked:retry-${retry}`,
      }),
    );
    return [retried, ...marked];
  }

  static getAggregateId(payload: RetryTraceErasureCommandData): string {
    return payload.requestId;
  }
}

function isTracesMarkedEvent(event: unknown): event is TraceErasureTracesMarkedEvent {
  return traceErasureTracesMarkedEventSchema.validate(event);
}

/** The start date this chunk was marked with before; none when no marking of it named one. */
function markedFloorOf({
  markedBefore,
  projectId,
  index,
}: {
  markedBefore: readonly TraceErasureTracesMarkedEvent[];
  projectId: string;
  index: number;
}): { tracesFromMs?: number } {
  const floors = markedBefore.flatMap(({ data }) =>
    data.projectId === projectId && data.chunk.index === index ? (data.tracesFromMs ?? []) : [],
  );
  return floors.length === 0 ? {} : { tracesFromMs: Math.min(...floors) };
}

/** Every page of one project's traces is marked, so its erasure can be told whole. */
export class FinishErasureMarkingCommand implements CommandHandler<
  Command<FinishErasureMarkingCommandData>,
  TraceErasureMarkingFinishedEvent
> {
  static readonly schema = defineCommandSchema(
    FINISH_ERASURE_MARKING_COMMAND_TYPE,
    finishErasureMarkingCommandDataSchema,
    "Record that every trace of a person in one project is marked for erasure",
  );

  handle(command: Command<FinishErasureMarkingCommandData>): TraceErasureMarkingFinishedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<TraceErasureMarkingFinishedEvent>({
        aggregateType: TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: TRACE_ERASURE_MARKING_FINISHED_EVENT_TYPE,
        version: TRACE_REMOVAL_EVENT_VERSION,
        data,
        idempotencyKey: `${data.requestId}:${data.projectId}:marking_finished`,
      }),
    ];
  }

  static getAggregateId(payload: FinishErasureMarkingCommandData): string {
    return payload.requestId;
  }
}

/** Marking stopped in one project; keyed by the step's cause, so each step fails once. */
export class RecordMarkingFailedCommand implements CommandHandler<
  Command<RecordMarkingFailedCommandData>,
  TraceErasureMarkingFailedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_MARKING_FAILED_COMMAND_TYPE,
    recordMarkingFailedCommandDataSchema,
    "Record that marking a person's traces in one project ran out of retries",
  );

  handle(command: Command<RecordMarkingFailedCommandData>): TraceErasureMarkingFailedEvent[] {
    const { tenantId: _tenantId, causeEventId, ...data } = command.data;
    return [
      EventUtils.createEvent<TraceErasureMarkingFailedEvent>({
        aggregateType: TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: TRACE_ERASURE_MARKING_FAILED_EVENT_TYPE,
        version: TRACE_REMOVAL_EVENT_VERSION,
        data,
        idempotencyKey: `${data.requestId}:${data.projectId}:${causeEventId}:marking_failed`,
      }),
    ];
  }

  static getAggregateId(payload: RecordMarkingFailedCommandData): string {
    return payload.requestId;
  }
}
