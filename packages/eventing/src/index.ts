/**
 * Event Sourcing Module: event sourcing infrastructure with explicit dependencies.
 */

// Module eventing seam
export type {
  EventingParticipation,
  FeatureEventing,
  FeatureEventingSetup,
  OwnAggregateEvents,
  OwnAggregatesErase,
  OwnAggregatesOfTraces,
  OwnAggregatesRebuild,
  OwnAggregatesFind,
  OwnAggregatesQuery,
  OwnEventsAppend,
  OwnEventStore,
  PriorEventsQuery,
  PriorEventsRead,
  ReadHintMap,
  ReadHintTarget,
} from "./pipeline/feature-eventing.ts";
export {
  PipelineEventStore,
  type OwnAggregateRefold,
  type OwnEventLog,
} from "./stores/pipelineEventStore.ts";
export {
  type EventUpcast,
  type PipelineUpcasts,
  type UpcastDeclaration,
  type UpcastDrain,
  upcastStepId,
} from "./upcast/eventUpcast.ts";
export {
  type ActiveUpcast,
  activeUpcastSchema,
  EventUpcastReader,
  type UpcastCoverageSource,
} from "./upcast/eventUpcastReader.ts";
export {
  type LaneAlias,
  type LaneTombstone,
  type RoutedLaneAlias,
  type PipelineLaneAliases,
} from "./upcast/laneAlias.ts";
export { pipelineUpcastsOf, upcastReplayEventSource } from "./upcast/upcastReplayEventSource.ts";

// Commands
export type { Command, CommandHandler, CommandHandlerResult } from "./commands/command.ts";
export type { CommandEnvelope } from "./commands/commandEnvelope.ts";
export { stripEnvelope, withCommandEnvelope } from "./commands/commandEnvelope.ts";
export type { CommandHandlerClass } from "./commands/commandHandlerClass.ts";
export type { CommandSchema } from "./commands/commandSchema.ts";
export { defineCommandSchema } from "./commands/commandSchema.ts";
export type { DefinedCommandClass, DefinedCommandEvent } from "./commands/defineCommand.ts";
export { defineCommand } from "./commands/defineCommand.ts";
export { eventIdempotencyKey } from "./commands/idempotency-key.ts";
// Domain types
export { AggregateTypeSchema, type AggregateType } from "./domain/aggregateType.ts";
export { createEventCatalogue, defineAggregate, EventCatalogue } from "./domain/definitions.ts";
export type { AggregateDefinition, EventDefinition } from "./domain/definitions.ts";
export type { ParsingSchema, PipelineEventSchema } from "./domain/eventSchemas.ts";
export type { TenantId } from "./domain/tenantId.ts";
export { createTenantId, TenantIdSchema } from "./domain/tenantId.ts";
export type { Event, EventType, Projection } from "./domain/types.ts";
export { EventMetadataBaseSchema, EventSchema, ProjectionSchema } from "./domain/types.ts";
export type { ExecutionTarget, RetentionPolicy, RetentionPolicyResolver } from "./runtime.types.ts";
export type { EventSourcingOptions } from "./eventSourcing.ts";
// Runtime
export { EventSourcing } from "./eventSourcing.ts";
// Pipeline (static definitions)
export {
  type DeclaredEvents,
  definePipeline,
  type PipelineBuilder,
  type PipelineDeclaration,
} from "./pipeline/staticBuilder.ts";
// The seam into a module: one declaration `.withEventing(...)` takes.
export {
  defineEventingModule,
  type EventingCommandSender,
  type EventingCommands,
  type EventingConnection,
  type EventingModule,
  type EventingSetup,
} from "./pipeline/eventingModule.ts";
export {
  type OpenPipelineDefinition,
  pipelineRetentionOf,
  type SealedPipelineDefinition,
  sealPipelineDefinition,
} from "./pipeline/sealedPipeline.ts";
export type {
  CommandHandlerOptions,
  NoCommands,
  RegisteredCommand,
  StaticPipelineDefinition,
} from "./pipeline/staticBuilder.types.ts";
// Pipeline (runtime)
export type {
  EventSourcingPipelineDefinition,
  PipelineMetadata,
  PipelineWithCommandHandlers,
  PipelineService,
  RegisteredPipeline,
} from "./pipeline/types.ts";
export type { MapEventHandlers } from "./projections/abstractMapProjection.ts";
export { AbstractMapProjection } from "./projections/abstractMapProjection.ts";
// Projections
export type {
  FoldProjectionDefinition,
  FoldProjectionOptions,
  FoldProjectionStore,
  FoldStateRead,
} from "./projections/foldProjection.types.ts";
export type {
  AppendStore,
  BulkAppendContext,
  MapProjectionDefinition,
  MapProjectionOptions,
} from "./projections/mapProjection.types.ts";
export type {
  PeerEvent,
  PeerEventSchema,
  PeerFoldProjectionDeclaration,
  PeerFoldSubscriberSpec,
  PeerMapProjectionDeclaration,
} from "./projections/peerProjection.ts";
export { RepositoryFoldStore } from "./projections/repositoryFoldStore.ts";
export type {
  SealedCommand,
  SealedCommandDefinition,
  TenantScopedPayload,
} from "./commands/sealedCommand.ts";
export { sealCommandClass } from "./commands/sealedCommand.ts";
export type {
  SealedFoldProjection,
  SealedMapProjection,
  SealedStateProjection,
} from "./projections/sealedProjection.ts";
export {
  sealFoldProjection,
  sealMapProjection,
  projectionConsumes,
  sealStateProjection,
} from "./projections/sealedProjection.ts";
export type {
  ProjectionCursor,
  StateProjectionDefinition,
  StateProjectionOptions,
  StateProjectionStore,
  StoredProjection,
  StoredProjectionRead,
} from "./projections/stateProjection.types.ts";
// Queues
export { EventSourcingPipeline } from "./runtimePipeline.ts";
// Services
export { EventSourcingService } from "./services/eventSourcingService.ts";
export type { JobRegistryEntry } from "./services/queues/queueManager.ts";
// Stores
export type {
  EventStore,
  EventStoreAggregateKey,
  EventStoreEventReadInput,
  EventStoreReadContext,
} from "./stores/eventStore.types.ts";
export type { EventAdmission } from "./stores/eventAdmission.types.ts";
export type { EventStoreGate } from "./stores/eventStoreGate.types.ts";
export {
  type AggregateEventsReadInput,
  EVENT_READ_WINDOW_MS,
  EventLogReadSeat,
  eventReadWindow,
  type EventReadSeat,
} from "./stores/eventReadSeat.ts";
export type {
  ProjectionStore,
  ProjectionStoreReadContext,
  ProjectionStoreWriteContext,
} from "./stores/projectionStore.types.ts";
// Event-only subscribers
export type {
  EventSubscriberContext,
  EventSubscriberDefinition,
  EventSubscriberOptions,
  PeerBatchSubscriberDefinition,
  PeerEventSubscriberDefinition,
  PeerSubscriberBatchItem,
  PeerSubscriberContext,
  PeerSubscriberDefinition,
  PeerSubscriberEnqueueOptions,
} from "./subscribers/eventSubscriber.types.ts";
export type { SubscriberDispatchDefinition } from "./subscribers/subscriber.types.ts";
export { throttledPerWindow, throttledWindow } from "./subscribers/throttleWindow.ts";

export type {
  CutoffInfo,
  DiscoveredAggregate,
  OccurredAtBounds,
  ReplayEvent,
  ReplayEventSource,
} from "./replay/replayEventSource.ts";
export { ReplayService } from "./replay/replayService.ts";

// Utilities
export { EventUtils } from "./utils/event.utils.ts";

// Framework authoring and runtime surfaces used by application composition.
export * from "./deferred.ts";
export * from "./disabledPipeline.ts";
export * from "./mapCommands.ts";
export * from "./parseErrorText.ts";
export * from "./pipeline/processBuilder.ts";
export * from "./pipeline/processManagerDefinition.ts";
export * from "./process-manager/index.ts";
export * from "./process-manager/failureDiagnostic.ts";
export * from "./process-manager/metrics.ts";
export * from "./process-manager/processRuntime.ts";
export { COMMAND_HANDOFF_PROCESS_NAME } from "./services/handoff/commandHandoff.ts";
export { HANDOFF_PROCESS_NAME } from "./services/handoff/failedHandoff.ts";
export * from "./projections/abstractFoldProjection.ts";
export * from "./projections/foldProjectionExecutor.ts";
export * from "./projections/foldCache/foldCacheEntry.ts";
export { findCachedFoldState } from "./projections/foldCache/foldCacheRead.ts";
export * from "./projections/mapProjectionExecutor.ts";
export * from "./projections/projectionRouter.ts";
export * from "./projections/projectionStoreContext.ts";
export * from "./projections/redisCachedFoldStore.ts";
export * from "./projections/stateProjectionExecutor.ts";
export * from "./queues/dispatchError.ts";
export * from "./queues/groupQueueFactory.ts";
export * from "./queues/queue.types.ts";
export * from "./projections/replayMarkerCheck.ts";
export * from "./replay/historyBatches.ts";
export * from "./replay/pMapLimited.ts";
export * from "./replay/replayConstants.ts";
export * from "./replay/replayEngine.ts";
export {
  EVENT_SOURCING_QUEUE_KEY_NAME,
  eventSourcingClaimsIndex,
  type ReplayClaimsIndex,
  ReplayClaimsIndexNotReadyError,
} from "./replay/replayClaimsIndex.ts";
export * from "./replay/replayLog.ts";
export * from "./replay/replayStatePath.ts";
export * from "./replay/replayMarkers.ts";
export * from "./replay/replayProjections.ts";
export * from "./replay/projectionLaneReplay.ts";
export * from "./replay/types.ts";
export * from "./services/errorHandling.ts";
export { type FoldReadAuthorizer, foldReadPurpose } from "./projections/foldReadPurpose.ts";
export {
  type CursorScope,
  type Freshness,
  freshnessOf,
} from "./projections/cursor/rules/freshnessOf.ts";
export * from "./stores/eventStoreUtils.ts";
export * from "./stores/abstractEventStore.ts";
export * from "./stores/eventStoreProducerOnly.ts";
export * from "./stores/baseMemoryProjectionStore.ts";
export * from "./stores/rehydrationWindow.ts";
export * from "./stores/repositories/eventRepository.types.ts";
export * from "./utils/compareOrdinal.ts";
