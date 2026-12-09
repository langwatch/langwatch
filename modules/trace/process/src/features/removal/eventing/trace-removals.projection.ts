import {
  type AppendStore,
  AbstractMapProjection,
  type MapEventHandlers,
  type StateProjectionDefinition,
} from "@langwatch/eventing";

import type { TraceErasureRequestRepository } from "../repositories/trace-erasure-request.repository.ts";
import {
  applyErasureRequestEvent,
  initialErasureRequestState,
  TRACE_ERASURE_REQUEST_PROJECTION_NAME,
  TRACE_ERASURE_REQUEST_PROJECTION_VERSION,
  type TraceErasureRequestState,
} from "../rules/trace-erasure-request.rules.ts";
import type { TraceRemovalRecord } from "../rules/trace-removal.rules.ts";
import {
  type TraceArchivedEvent,
  traceArchivedEventSchema,
  type TraceErasureEvent,
  traceErasureCompletedEventSchema,
  traceErasureErasingStartedEventSchema,
  traceErasureFailedEventSchema,
  traceErasureMarkingFailedEventSchema,
  traceErasureMarkingFinishedEventSchema,
  traceErasureRequestedEventSchema,
  traceErasureRetriedEventSchema,
  traceErasureTracesErasedEventSchema,
  type TraceErasureTracesMarkedEvent,
  traceErasureTracesMarkedEventSchema,
  type TraceRestoredEvent,
  traceRestoredEventSchema,
} from "./trace-removal.events.ts";

/** The map projections' names, which are also their replay lanes. */
const TRACE_REMOVALS_PROJECTION_NAME = "traceRemovals";
const TRACE_ERASURE_MARKS_PROJECTION_NAME = "traceErasureMarks";

const removalEvents = [traceArchivedEventSchema, traceRestoredEventSchema] as const;
const erasureMarkEvents = [traceErasureTracesMarkedEventSchema] as const;

/** `trace_removals` rows for archive and restore: the later act wins, never over a delete. */
export class TraceRemovalsMapProjection
  extends AbstractMapProjection<TraceRemovalRecord, typeof removalEvents>
  implements MapEventHandlers<typeof removalEvents, TraceRemovalRecord>
{
  readonly name = TRACE_REMOVALS_PROJECTION_NAME;
  readonly targetTable = "trace_removals";
  readonly store: AppendStore<TraceRemovalRecord>;
  protected readonly events = removalEvents;

  private constructor(store: AppendStore<TraceRemovalRecord>) {
    super();
    this.store = store;
  }

  static create({ store }: { store: AppendStore<TraceRemovalRecord> }): TraceRemovalsMapProjection {
    return new TraceRemovalsMapProjection(store);
  }

  mapTraceArchived(event: TraceArchivedEvent): TraceRemovalRecord {
    const { projectId, archivedByUserId, traces } = event.data;
    return {
      tenantId: projectId,
      rows: traces.map((trace) => ({
        tenantId: projectId,
        traceId: trace.traceId,
        state: "archived",
        occurredAt: trace.occurredAt,
        removedAt: event.occurredAt,
        removedByUserId: archivedByUserId,
        eraseAt: trace.eraseAt,
        requestId: "",
        updatedAt: event.occurredAt,
      })),
    };
  }

  mapTraceRestored(event: TraceRestoredEvent): TraceRemovalRecord {
    const { projectId, restoredByUserId, traceIds } = event.data;
    return {
      tenantId: projectId,
      rows: traceIds.map((traceId) => ({
        tenantId: projectId,
        traceId,
        state: "restored",
        occurredAt: event.occurredAt,
        removedAt: event.occurredAt,
        removedByUserId: restoredByUserId,
        eraseAt: null,
        requestId: "",
        updatedAt: event.occurredAt,
      })),
    };
  }
}

/** `trace_removals` rows for a GDPR request: each marked trace is hidden for good, at once. */
export class TraceErasureMarksMapProjection
  extends AbstractMapProjection<TraceRemovalRecord, typeof erasureMarkEvents>
  implements MapEventHandlers<typeof erasureMarkEvents, TraceRemovalRecord>
{
  readonly name = TRACE_ERASURE_MARKS_PROJECTION_NAME;
  readonly targetTable = "trace_removals";
  readonly store: AppendStore<TraceRemovalRecord>;
  protected readonly events = erasureMarkEvents;

  private constructor(store: AppendStore<TraceRemovalRecord>) {
    super();
    this.store = store;
  }

  static create({
    store,
  }: {
    store: AppendStore<TraceRemovalRecord>;
  }): TraceErasureMarksMapProjection {
    return new TraceErasureMarksMapProjection(store);
  }

  mapTraceErasureTracesMarked(event: TraceErasureTracesMarkedEvent): TraceRemovalRecord {
    const { projectId, requestId, requestedByUserId, traceIds } = event.data;
    return {
      tenantId: projectId,
      rows: traceIds.map((traceId) => ({
        tenantId: projectId,
        traceId,
        state: "deleted",
        occurredAt: event.occurredAt,
        removedAt: event.occurredAt,
        removedByUserId: requestedByUserId,
        eraseAt: null,
        requestId,
        updatedAt: event.occurredAt,
      })),
    };
  }
}

const erasureEventTypes = [
  traceErasureRequestedEventSchema,
  traceErasureTracesMarkedEventSchema,
  traceErasureErasingStartedEventSchema,
  traceErasureTracesErasedEventSchema,
  traceErasureCompletedEventSchema,
  traceErasureFailedEventSchema,
  traceErasureRetriedEventSchema,
  traceErasureMarkingFinishedEventSchema,
  traceErasureMarkingFailedEventSchema,
].map((schema) => schema.shape.type.value);

/** The `TraceErasureRequest` row: the request's record, folded from its own events. */
export function traceErasureRequestProjection({
  requests,
}: {
  requests: TraceErasureRequestRepository;
}): StateProjectionDefinition<TraceErasureRequestState, TraceErasureEvent> {
  return {
    name: TRACE_ERASURE_REQUEST_PROJECTION_NAME,
    version: TRACE_ERASURE_REQUEST_PROJECTION_VERSION,
    eventTypes: erasureEventTypes,
    init: initialErasureRequestState,
    apply: applyErasureRequestEvent,
    store: {
      get: (requestId) => requests.getProjection({ requestId }),
      store: (projection) => requests.storeProjection({ projection }),
    },
  };
}
