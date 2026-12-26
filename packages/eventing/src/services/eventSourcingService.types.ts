import type { createLogger } from "@langwatch/observability";

import type { SealedCommand } from "../commands/sealedCommand.ts";
import type { AggregateType } from "../domain/aggregateType.ts";
import type { Event, EventOrderingStrategy } from "../domain/types.ts";
import type { ProcessStore } from "../process-manager/stores/processStore.types.ts";
import type { ProjectionRegistry } from "../projections/projectionRegistry.ts";
import type { ReplayMarkerChecker } from "../projections/replayMarkerCheck.ts";
import type {
  SealedFoldProjection,
  SealedMapProjection,
  SealedStateProjection,
} from "../projections/sealedProjection.ts";
import type { EventSourcedQueueProcessor } from "../queues/index.ts";
import type { ExecutionTarget, RetentionPolicyResolver } from "../runtime.types.ts";
import type { EventAdmission } from "../stores/eventAdmission.types.ts";
import type { EventStore } from "../stores/eventStore.types.ts";
import type { EventStoreGate } from "../stores/eventStoreGate.types.ts";
import type { EventSubscriberDefinition } from "../subscribers/eventSubscriber.types.ts";
import type { SubscriberDispatchDefinition } from "../subscribers/subscriber.types.ts";
import type { JobRegistryEntry } from "./queues/queueManager.ts";

/**
 * Options for configuring event sourcing behavior.
 */
export interface EventOrderingOptions<EventType extends Event = Event> {
  /**
   * Strategy for ordering events when building projections.
   * Defaults to "createdAt" (chronological order).
   */
  ordering?: EventOrderingStrategy<EventType>;
}

/**
 * Configuration options for EventSourcingService.
 */
export interface EventSourcingServiceOptions<
  EventType extends Event = Event,
  _ProjectionTypes extends Record<string, unknown> = Record<string, unknown>,
> {
  /**
   * The pipeline name for this service.
   */
  pipelineName: string;
  /**
   * The aggregate type this service manages (e.g., "trace", "user").
   */
  aggregateType: AggregateType;
  /** Complete event vocabulary owned by the aggregate. */
  allowedEventTypes: readonly string[];
  /**
   * Event store for persisting and retrieving events.
   */
  eventStore: EventStore<EventType>;
  /**
   * Fold projections (stateful, reduce events into accumulated state).
   */
  foldProjections?: SealedFoldProjection<EventType>[];
  /** Default operational projections (direct store load/apply/store). */
  stateProjections?: SealedStateProjection<EventType>[];
  /**
   * Map projections (stateless, transform individual events into records).
   */
  mapProjections?: SealedMapProjection<EventType>[];
  /**
   * Service-level options (e.g., event ordering strategy).
   */
  serviceOptions?: EventOrderingOptions<EventType>;
  /**
   * Optional logger for logging events and errors.
   */
  logger?: ReturnType<typeof createLogger>;
  /** Optional application-owned transform used to keep projection queue payloads lean. */
  prepareEventForProjection?: (event: EventType) => EventType;

  /** Which of a command's events may be stored; absent, all of them. */
  eventStoreGate?: EventStoreGate<EventType> | undefined;

  /** Which events may still be stored and projected; absent, all of them. */
  eventAdmission?: EventAdmission<EventType> | undefined;
  /**
   * Global queue processor shared across all pipelines.
   */
  globalQueue?: EventSourcedQueueProcessor<Record<string, unknown>>;
  /**
   * Global job registry shared across all pipelines.
   */
  globalJobRegistry?: Map<string, JobRegistryEntry>;
  /** Parses a queued event with the pipeline's schema for its type (§9). */
  parseEvent: (value: unknown) => EventType;
  /**
   * Command handler registrations for this pipeline.
   */
  commandRegistrations?: readonly SealedCommand<EventType>[];
  /**
   * Subscribers (post-fold side-effect handlers) for this pipeline.
   * `ReadonlyArray` since the service only reads it, so an `as const` list
   * doesn't need widening to satisfy a parameter nothing writes to.
   */
  foldSubscribers?: readonly {
    foldName: string;
    definition: SubscriberDispatchDefinition<EventType>;
  }[];
  /**
   * Subscribers (post-map side-effect handlers) for this pipeline.
   */
  mapSubscribers?: readonly {
    mapName: string;
    definition: SubscriberDispatchDefinition<EventType>;
  }[];
  /** Live event-only consumers, independent of projection state. */
  subscribers?: EventSubscriberDefinition<EventType>[];
  /**
   * Optional global projection registry for cross-pipeline projections.
   * When provided, events are dispatched to global projections after local dispatch.
   * Uses base Event type because the registry receives events from all pipelines.
   */
  globalRegistry?: ProjectionRegistry<Event>;
  /**
   * The process store whose outbox records a lane that failed to stage, so it
   * is re-driven rather than dropped. Absent, the failure is only logged.
   */
  handoffStore?: ProcessStore;
  /**
   * Process role — controls whether queue consumers are started.
   * "web": skip queue consumers (only dispatch to queues)
   * "worker" | undefined: start all consumers
   */
  executionTarget?: ExecutionTarget;
  /**
   * Optional replay marker checker for coordinating with projection-replay.
   * When provided, fold projections check for active replay markers before
   * processing events, deferring or skipping as needed.
   */
  replayMarkerChecker?: ReplayMarkerChecker;
  retentionPolicyResolver?: RetentionPolicyResolver;
  /**
   * Process composition enables this for production workers and API processes.
   * It keeps an accidentally inline projection visible without Eventing reading
   * the host environment.
   */
  warnWhenProjectionsRunInline?: boolean;
}
