import { createTenantId } from "../domain/tenantId.ts";
import type { Event, Projection } from "../domain/types.ts";
import { peerOwnerOf } from "../pipeline/peerOwner.ts";
import type { SealedPipelineDefinition } from "../pipeline/sealedPipeline.ts";
import type {
  PeerLane,
  RegisteredCommand,
  StaticPipelineDefinition,
} from "../pipeline/staticBuilder.types.ts";
import type {
  FoldProjectionDefinition,
  FoldProjectionOptions,
  FoldProjectionStore,
} from "../projections/foldProjection.types.ts";
import { RedisCachedFoldStore } from "../projections/redisCachedFoldStore.ts";
import {
  projectionConsumes,
  type SealedFoldProjection,
  type SealedStateProjection,
  sealFoldProjection,
  sealMapProjection,
  sealStateProjection,
} from "../projections/sealedProjection.ts";
import type { StateProjectionDefinition } from "../projections/stateProjection.types.ts";
import type { RetentionPolicyResolver } from "../runtime.types.ts";
import type { ReplayEvent } from "./replayEventSource.ts";
import type {
  RegisteredFoldProjection,
  RegisteredMapProjection,
  RegisteredStateProjection,
} from "./types.ts";

/** Every projection a process registered, in the shape a replay rebuilds it. */
export interface ReplayProjections {
  projections: RegisteredFoldProjection[];
  mapProjections: RegisteredMapProjection[];
  stateProjections: RegisteredStateProjection[];
}

/**
 * Reads the replayable projections off the registered pipelines (ARCHITECTURE §9): a fold's
 * Redis-cached store is unwrapped to its durable tier, and a map carries the `targetTable` its
 * owner declared, so no list outside the owning module names a store or a table.
 */
export function replayProjectionsOf(
  definitions: readonly SealedPipelineDefinition[],
): ReplayProjections {
  const replayable: ReplayProjections = {
    projections: [],
    mapProjections: [],
    stateProjections: [],
  };
  for (const sealed of definitions) {
    const own = sealed.open((definition) => replayProjectionsOfPipeline(definition));
    replayable.projections.push(...own.projections);
    replayable.mapProjections.push(...own.mapProjections);
    replayable.stateProjections.push(...own.stateProjections);
    // A peer lane writes under its declaring pipeline's retention, as its live registration does.
    const host = sealed.open((definition) => retentionOf(definition));
    for (const peer of sealed.open((definition) => peerLanesOf(definition))) {
      if (peer.kind === "fold") {
        replayable.projections.push({ ...replayPeerFold({ definitions, peer }), ...host });
      } else replayable.mapProjections.push({ ...replayPeerMap({ definitions, peer }), ...host });
    }
  }
  return replayable;
}

/**
 * A peer lane (§9) rebuilt from its owner's events: it runs on the global registry, so its pause
 * entry names the `global` pipeline, and it reads under the aggregate type of the one owner.
 */
function peerIdentity({
  definitions,
  lane,
  eventTypes,
}: {
  definitions: readonly SealedPipelineDefinition[];
  lane: string;
  eventTypes: readonly string[];
}) {
  const owner = peerOwnerOf({ definitions, lane, eventTypes });
  return {
    pipelineName: "global",
    aggregateType: owner.metadata.aggregateType,
    source: "global" as const,
    projectionName: lane,
  };
}

function replayPeerFold({
  definitions,
  peer: { projection },
}: {
  definitions: readonly SealedPipelineDefinition[];
  peer: Extract<PeerLane, { kind: "fold" }>;
}): RegisteredFoldProjection {
  const { name, eventTypes } = projection.definition;
  return {
    ...peerIdentity({ definitions, lane: name, eventTypes }),
    ...replayFold(projection),
    pauseKey: `global/projection/${name}`,
    kind: "fold",
  };
}

function replayPeerMap({
  definitions,
  peer: { projection },
}: {
  definitions: readonly SealedPipelineDefinition[];
  peer: Extract<PeerLane, { kind: "map" }>;
}): RegisteredMapProjection {
  const { name, eventTypes, targetTable } = projection.definition;
  return {
    ...peerIdentity({ definitions, lane: name, eventTypes }),
    ...projection.open((own) => sealMapProjection(own)),
    pauseKey: `global/handler/${name}`,
    kind: "map",
    ...(targetTable === undefined ? {} : { targetTable }),
  };
}

/** A pipeline's declared retention, spread onto each projection a replay rebuilds for it. */
function retentionOf(definition: Pick<StaticPipelineDefinition, "retentionPolicyResolver">): {
  retentionPolicyResolver?: RetentionPolicyResolver;
} {
  const { retentionPolicyResolver } = definition;
  return retentionPolicyResolver === undefined ? {} : { retentionPolicyResolver };
}

function peerLanesOf<
  EventType extends Event,
  ProjectionTypes extends Record<string, Projection>,
  Commands extends RegisteredCommand,
>(definition: StaticPipelineDefinition<EventType, ProjectionTypes, Commands>): PeerLane[] {
  return (definition.globalProjections ?? []).flatMap(({ peer }) => (peer ? [peer] : []));
}

/**
 * The ADR-022 lean for replayed events: each pipeline declaring the event's type and a
 * projection preparation applies it, as live dispatch does before its projections.
 */
export function replayLeanOf(
  definitions: readonly SealedPipelineDefinition[],
): (event: ReplayEvent) => ReplayEvent {
  const leans = definitions.flatMap((sealed) => sealed.open((definition) => leanOf(definition)));
  if (leans.length === 0) return (event) => event;
  return (event) => leans.reduce((leaned, lean) => lean(leaned), event);
}

/** The durable tier a replay writes: never the Redis cache in front of it, whose entry it drops. */
export function durableFoldStoreOf<State>(
  store: FoldProjectionStore<State>,
): FoldProjectionStore<State> {
  return store instanceof RedisCachedFoldStore ? store.replayTier() : store;
}

function leanOf<
  EventType extends Event,
  ProjectionTypes extends Record<string, Projection>,
  Commands extends RegisteredCommand,
>(
  definition: StaticPipelineDefinition<EventType, ProjectionTypes, Commands>,
): ((event: ReplayEvent) => ReplayEvent)[] {
  const prepare = definition.prepareEventForProjection;
  const eventTypes = definition.aggregate.events.map((event) => event.type);
  if (!prepare || eventTypes.length === 0) return [];
  const declares = projectionConsumes<EventType, Event>({ eventTypes });
  return [
    (event) => {
      const domainEvent: Event = { ...event, tenantId: createTenantId(event.tenantId) };
      if (!declares(domainEvent)) return event;
      return { ...event, data: prepare(domainEvent).data };
    },
  ];
}

function replayProjectionsOfPipeline<
  EventType extends Event,
  ProjectionTypes extends Record<string, Projection>,
  Commands extends RegisteredCommand,
>(definition: StaticPipelineDefinition<EventType, ProjectionTypes, Commands>): ReplayProjections {
  const { name: pipelineName, aggregateType } = definition.metadata;
  const identity = {
    pipelineName,
    aggregateType,
    source: "pipeline" as const,
    ...retentionOf(definition),
  };

  const projections = Array.from(definition.foldProjections.values()).map(
    (fold): RegisteredFoldProjection => ({
      ...identity,
      ...replayFold(fold),
      projectionName: fold.definition.name,
      // Folds enqueue as `__jobType=projection`, so the pause entry names that segment.
      pauseKey: `${pipelineName}/projection/${fold.definition.name}`,
      kind: "fold",
    }),
  );
  const mapProjections = Array.from(definition.mapProjections.values()).map(
    (map): RegisteredMapProjection => ({
      ...identity,
      ...map.open((own) => sealMapProjection(own)),
      projectionName: map.definition.name,
      // Maps enqueue as `__jobType=handler`; the dispatcher's pause check reads that segment.
      pauseKey: `${pipelineName}/handler/${map.definition.name}`,
      kind: "map",
      ...(map.definition.targetTable === undefined
        ? {}
        : { targetTable: map.definition.targetTable }),
    }),
  );
  const stateProjections = Array.from(definition.stateProjections?.values() ?? []).map(
    (state): RegisteredStateProjection => ({
      ...identity,
      ...replayState(state),
      projectionName: state.definition.name,
      pauseKey: `${pipelineName}/stateProjection/${state.definition.name}`,
      kind: "state",
    }),
  );
  return { projections, mapProjections, stateProjections };
}

/** A fold over its pipeline's events, opened over any replayed event through its own guard. */
function replayFold<EventType extends Event>(
  sealed: SealedFoldProjection<EventType>,
): SealedFoldProjection<Event> {
  return sealed.open((fold) => sealFoldProjection(widenedFold(fold)));
}

function widenedFold<State, EventType extends Event>(
  fold: FoldProjectionDefinition<State, EventType>,
): FoldProjectionDefinition<State, Event> {
  const consumes = projectionConsumes<EventType, Event>(fold);
  const key = fold.key;
  return {
    name: fold.name,
    version: fold.version,
    eventTypes: fold.eventTypes,
    init: () => fold.init(),
    apply: (state, event) => (consumes(event) ? fold.apply(state, event) : state),
    store: durableFoldStoreOf(fold.store),
    LastEventOccurredAtKey: fold.LastEventOccurredAtKey,
    ...(key === undefined
      ? {}
      : { key: (event: Event) => (consumes(event) ? key(event) : event.aggregateId) }),
    ...(fold.options === undefined ? {} : { options: widenedFoldOptions(fold.options, consumes) }),
  };
}

/** The fold's options over any event: its enqueue filter judges only the events it consumes. */
function widenedFoldOptions<EventType extends Event>(
  { enqueue, ...rest }: FoldProjectionOptions<EventType>,
  consumes: (event: Event) => event is EventType,
): FoldProjectionOptions<Event> {
  const filter = enqueue?.filter;
  return {
    ...rest,
    ...(filter && { enqueue: { filter: (event: Event) => !consumes(event) || filter(event) } }),
  };
}

function replayState<EventType extends Event>(
  sealed: SealedStateProjection<EventType>,
): SealedStateProjection<Event> {
  return sealed.open((state) => sealStateProjection(widenedState(state)));
}

function widenedState<State, EventType extends Event>(
  state: StateProjectionDefinition<State, EventType>,
): StateProjectionDefinition<State, Event> {
  const consumes = projectionConsumes<EventType, Event>(state);
  const key = state.key;
  return {
    name: state.name,
    version: state.version,
    eventTypes: state.eventTypes,
    init: () => state.init(),
    apply: (current, event) => (consumes(event) ? state.apply(current, event) : current),
    store: state.store,
    ...(key === undefined
      ? {}
      : { key: (event: Event) => (consumes(event) ? key(event) : event.aggregateId) }),
    ...(state.options === undefined ? {} : { options: state.options }),
  };
}
