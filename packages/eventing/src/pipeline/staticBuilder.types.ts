import type { ExhaustedOutcome } from "@langwatch/group-queue";

import type { SealedCommand } from "../commands/sealedCommand.ts";
import type { AggregateDefinition } from "../domain/definitions.ts";
import type { PipelineEventSchema } from "../domain/eventSchemas.ts";
import type { Event, Projection } from "../domain/types.ts";
import type { FoldProjectionOptions } from "../projections/foldProjection.types.ts";
import type { MapProjectionOptions } from "../projections/mapProjection.types.ts";
import type { ProjectionRegistry } from "../projections/projectionRegistry.ts";
import type {
  SealedFoldProjection,
  SealedMapProjection,
  SealedStateProjection,
} from "../projections/sealedProjection.ts";
import type { DeduplicationStrategy, LimitedSlots } from "../queues/queue.types.ts";
import type { RetentionPolicyResolver } from "../runtime.types.ts";
import type { EventAdmission } from "../stores/eventAdmission.types.ts";
import type { EventStoreGate } from "../stores/eventStoreGate.types.ts";
import type { EventSubscriberDefinition } from "../subscribers/eventSubscriber.types.ts";
import type { SubscriberDispatchDefinition } from "../subscribers/subscriber.types.ts";
import type { PipelineUpcasts } from "../upcast/eventUpcast.ts";
import type { LaneAlias } from "../upcast/laneAlias.ts";
import type { ProcessManagerDefinition } from "./processManagerDefinition.ts";
import type { PipelineMetadata } from "./types.ts";

/**
 * Queue serialization and append-coalescing options (ADR-066 pillar 2), shared
 * by both {@link CommandHandlerOptions} declarations. Declared once so both
 * interfaces extend it rather than hand-syncing two copies.
 */
export interface CommandSerializationOptions<Payload> {
  /**
   * Serialize this command with every other command enabling the option for
   * the same tenant and aggregate, keeping command handling, event append and
   * projection staging atomic — other aggregates still run concurrently.
   */
  serializeByAggregate?: boolean;
  /** Coalesce appends when aggregate produces events faster than they drain; see ADR-066. */
  coalesceMaxBatch?: number | ((payload: Payload) => number);
  /**
   * Optional byte cap for a coalesced batch (ADR-066 pillar 2). The drain
   * stops before a job that would exceed it (a too-large job dispatches on
   * its own); only consulted when `coalesceMaxBatch` enables coalescing.
   */
  coalesceMaxBytes?: number;
  /**
   * What a job that exhausts its retries (or fails non-retryably) does to its group: block it
   * (the default) or dead-letter the job and drain on. Only where order is not load-bearing.
   */
  onExhausted?: ExhaustedOutcome;
  /**
   * The command brings in old aggregates whole: they are folded in memory and each projection is
   * written once, and no subscriber or other pipeline is told (ADR-289). Never coalesced.
   */
  history?: boolean;
  /**
   * `true` for a command that calls slow services, so the tenant's other work always finds a
   * slot; see {@link LimitedSlots}. With `serializeByAggregate` the group is shared, so every
   * such command of the aggregate is held to it.
   */
  limitedSlots?: LimitedSlots;
}

/**
 * Options for configuring a command handler in a static pipeline definition.
 */
export interface CommandHandlerOptions<Payload> extends CommandSerializationOptions<Payload> {
  getAggregateId?: (payload: Payload) => string;
  getGroupKey?: (payload: Payload) => string;
  makeJobId?: (payload: Payload) => string;
  delay?: number;
  concurrency?: number;
  deduplication?: DeduplicationStrategy<Payload>;
  spanAttributes?: (payload: Payload) => Record<string, string | number | boolean>;
}

/**
 * Represents a registered command with its name and payload type.
 */
export type RegisteredCommand = {
  name: string;
  payload: unknown;
};

/**
 * Default type for when no commands are registered.
 */
export type NoCommands = never;

/** Static pipeline definition importable without runtime dependencies. */
/** A cross-pipeline map projection, registered onto the runtime's global registry. */
export interface GlobalProjection {
  readonly name: string;
  /** `host` carries the declaring pipeline's retention, which its peer lanes write under. */
  readonly register: (
    registry: ProjectionRegistry<Event>,
    host?: { retentionPolicyResolver?: RetentionPolicyResolver },
  ) => void;
  /** Set on a peer fold or map: the lane as registered, which a projection replay rebuilds. */
  readonly peer?: PeerLane;
}

/** A peer projection's lane, its owner events parsed by the contract (§9). */
export type PeerLane =
  | { readonly kind: "fold"; readonly projection: SealedFoldProjection<Event> }
  | { readonly kind: "map"; readonly projection: SealedMapProjection<Event> };

export interface StaticPipelineDefinition<
  EventType extends Event = Event,
  _ProjectionTypes extends Record<string, Projection> = Record<string, Projection>,
  RegisteredCommands extends RegisteredCommand = NoCommands,
> {
  /** The aggregate and complete event vocabulary owned by this pipeline. */
  aggregate: AggregateDefinition;

  /** The contract's event schemas by type, declared with `.withEvents` (ARCHITECTURE §9). */
  eventSchemas: ReadonlyMap<string, PipelineEventSchema>;

  /** Parses a queued event with the schema its pipeline declared for its type (§9). */
  parseEvent: (value: unknown) => EventType;

  /** Pipeline metadata for introspection and tooling */
  metadata: PipelineMetadata;

  /**
   * Process-composed payload preparation between durable event storage and
   * live projection/subscriber dispatch. The event store always receives the
   * original event.
   */
  prepareEventForProjection?: (event: EventType) => EventType;

  /** Which of a command's events may be stored; absent, all of them. */
  eventStoreGate?: EventStoreGate<EventType> | undefined;

  /** Which events may still be stored and projected; absent, all of them. */
  eventAdmission?: EventAdmission<EventType> | undefined;

  /**
   * Each tenant's retention, stamped on the rows this pipeline's projections write, declared from
   * the owning module's data-retention dependency. Registration prefers it to the runtime's (§9).
   */
  retentionPolicyResolver?: RetentionPolicyResolver;

  /** Stored event types read as current ones, declared with `.withUpcasts` (§9). */
  upcasts?: PipelineUpcasts;

  /** Former lane keys this pipeline's lanes also consume for one release (round 49 E4). */
  laneAliases?: readonly LaneAlias[];

  /** Fold projections (stateful, reduce events into state) registered in this pipeline */
  foldProjections: Map<
    string,
    SealedFoldProjection<EventType> & { options?: FoldProjectionOptions }
  >;

  /** Postgres operational state projections registered by the pipeline. */
  stateProjections?: Map<string, SealedStateProjection<EventType>>;

  /** Map projections (stateless, transform individual events) registered in this pipeline */
  mapProjections: Map<string, SealedMapProjection<EventType> & { options?: MapProjectionOptions }>;

  /** Command handlers registered in this pipeline */
  commands: SealedCommand<EventType>[];

  /** Subscribers attached to fold projections (post-fold side-effect handlers) */
  foldSubscribers: Map<
    string,
    {
      projectionName: string;
      definition: SubscriberDispatchDefinition<EventType>;
    }
  >;

  /** Subscribers attached to map projections (post-map side-effect handlers) */
  mapSubscribers: Map<
    string,
    {
      projectionName: string;
      definition: SubscriberDispatchDefinition<EventType>;
    }
  >;

  /** Live event consumers that are independent of fold/map projections. */
  eventSubscribers: Map<string, EventSubscriberDefinition<EventType>>;

  /** Process managers mounted on this pipeline (ADR-049/052). */
  processManagers: Map<string, ProcessManagerDefinition>;

  /** Global-registry lanes: map projections over every pipeline's events; peer subscribers. */
  globalProjections?: readonly GlobalProjection[];

  /** Type-level marker for registered commands (not used at runtime) */
  readonly _registeredCommands?: RegisteredCommands;
}
