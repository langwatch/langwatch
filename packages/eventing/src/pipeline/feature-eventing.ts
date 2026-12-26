import type { Event as StoredEvent } from "../domain/types.ts";
import type { EventEraseScope } from "../stores/eventEraseScope.ts";

/**
 * Whether this process only sends on a pipeline, or also drains it: the api produces, the
 * worker folds, maps, subscribes and runs process managers. "describe" builds the consume
 * side to be listed, never run, so it reads the worker's dependencies only when a handler runs.
 */
export type EventingParticipation = "produce" | "consume" | "describe";

/**
 * The seam between a module and the event-sourced half of a process (ADR-144): what a module's
 * eventing declaration is handed when a process installs it. `Resources` is the process's resource
 * owner, supplied by the composing package.
 */
export interface FeatureEventingSetup<Repositories, App, ProcessStore, Resources = unknown> {
  readonly participation: EventingParticipation;
  /** The module's own repositories, on the backend this process selected. */
  readonly repositories: Repositories;
  /** The module's app, already constructed. */
  readonly app: App;
  /** The process state this graph leases and prunes. Another graph's store
   * would prune another process's outbox rows. */
  readonly processStore: ProcessStore;
  /** Earlier events of this pipeline's own aggregate; absent only in a hand-built test setup. */
  readonly priorEvents?: PriorEventsRead;
  /** This pipeline's own streams, appended and read; absent only in a hand-built test setup. */
  readonly eventStore?: OwnEventStore;
  /** The module's resource owner: what a consumer builds, it drains on shutdown here. */
  readonly resources?: Resources;
  /** Wakes the named process manager's outbox worker in this process; a no-op where none runs. */
  readonly notifyOutbox?: (processName: string) => void;
}

/** One aggregate of the reading pipeline's own type; `accepts` keeps the events it declared. */
export interface PriorEventsQuery<Event> {
  readonly tenantId: string;
  readonly aggregateId: string;
  readonly accepts: (event: unknown) => event is Event;
}

/** A command's read of its own aggregate's earlier events, oldest first (WP-5 ruling 2). */
export type PriorEventsRead = <Event>(query: PriorEventsQuery<Event>) => Promise<readonly Event[]>;

/** Many aggregates of the reading pipeline's own type; `accepts` keeps the events it declared. */
export interface OwnAggregatesQuery<Event> {
  readonly aggregates: readonly { readonly tenantId: string; readonly aggregateId: string }[];
  readonly accepts: (event: unknown) => event is Event;
}

/** One asked aggregate's accepted events, oldest first; empty when it holds none. */
export interface OwnAggregateEvents<Event> {
  readonly tenantId: string;
  readonly aggregateId: string;
  readonly events: readonly Event[];
}

/** Every asked aggregate's events in one read, in the order asked, each aggregate once. */
export type OwnAggregatesFind = <Event>(
  query: OwnAggregatesQuery<Event>,
) => Promise<readonly OwnAggregateEvents<Event>[]>;

/** Events for one tenant, each of the appending pipeline's own aggregate type. */
export interface OwnEventsAppend {
  readonly tenantId: string;
  readonly events: readonly StoredEvent[];
}

/**
 * Aggregates of the erasing pipeline's own type on one tenant, whose events an erasure deletes;
 * with `traceIdPath` and `traceIds` only their events naming one of those traces, and with
 * `eventIds` only those events (ADR-217 §12).
 */
export interface OwnAggregatesErase {
  readonly tenantId: string;
  readonly aggregateIds: readonly string[];
  readonly traceIdPath?: readonly string[];
  readonly traceIds?: readonly string[];
  readonly eventIds?: readonly string[];
}

/**
 * Traces on one tenant, and the JSON keys from the payload root where an event names its trace, or
 * a list of its traces.
 */
export interface OwnAggregatesOfTraces {
  readonly tenantId: string;
  readonly traceIdPath: readonly string[];
  readonly traceIds: readonly string[];
  /** No event of these traces was received before this, epoch ms; absent or 0 narrows nothing. */
  readonly receivedAtFromMs?: number | undefined;
}

/** Aggregates of the rebuilding pipeline's own type on one tenant, whose fold rows it refolds. */
export interface OwnAggregatesRebuild {
  readonly tenantId: string;
  readonly aggregateIds: readonly string[];
  /** The erasure this rebuild is part of, the same on its retries: it deletes a row once. */
  readonly erasureId: string;
  /**
   * What the erases before it took from an aggregate. Its history is read from a replica that may
   * still hold those events, and the rebuild leaves them out.
   */
  readonly erasedFrom?: ((aggregateId: string) => readonly EventEraseScope[]) | undefined;
}

/**
 * A pipeline's own event store (Alex, 2026-10-05): it appends to and reads the aggregate its
 * definition declares and nothing else, so no module holds the shared runtime to reach its log.
 * Spec: packages/eventing/specs/own-event-store.feature.
 */
export interface OwnEventStore {
  readonly append: (input: OwnEventsAppend) => Promise<void>;
  readonly read: PriorEventsRead;
  readonly findAggregates: OwnAggregatesFind;
  /**
   * The ids of its own aggregates holding an event that names one of these traces, each once. It
   * reads the tenant's events of this type, so it is for an erasure, never a request (ADR-217 §12).
   */
  readonly findAggregateIdsOfTraces?: (input: OwnAggregatesOfTraces) => Promise<readonly string[]>;
  /** Deletes its own aggregates' events for a GDPR erasure (ADR-217); waits for the delete. */
  readonly erase?: (input: OwnAggregatesErase) => Promise<void>;
  /**
   * Refolds its own aggregates' fold rows from the events left after an erase, deleting a row with
   * none left (ADR-217 §12); returns once every refold ran in its aggregate's own queue slot.
   */
  readonly rebuild?: (input: OwnAggregatesRebuild) => Promise<void>;
}

/**
 * A module's eventing declaration, with its pipeline's own types erased.
 * `Repositories` and `App` are the module's, so a declaration written against
 * another module's app is not assignable where `.withEventing` takes it.
 */
export interface FeatureEventing<
  Repositories = unknown,
  App = unknown,
  ProcessStore = unknown,
  Definition = unknown,
  Resources = unknown,
> {
  /** The pipeline's name, so a refusal names it without building anything. */
  readonly pipeline: string;
  build(setup: FeatureEventingSetup<Repositories, App, ProcessStore, Resources>): Definition;
  /** What the module does with the senders registration answered with. */
  connect?(bound: Readonly<{ app: App; commands: Readonly<Record<string, unknown>> }>): void;
}

/** A read an event makes stale, and the event data field naming the hint's tenant. */
export type ReadHintTarget = Readonly<{ path: string; scope?: string }>;

/** Committed event type to the reads it makes stale (record §10, read-hints.feature). */
export type ReadHintMap = ReadonlyMap<string, readonly ReadHintTarget[]>;
