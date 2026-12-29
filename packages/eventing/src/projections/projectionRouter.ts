import {
  isQueueStagingClosed,
  isTenantBacklogFull,
  type ExhaustedOutcome,
} from "@langwatch/group-queue";
import { createLogger } from "@langwatch/observability";
import { SpanKind } from "@opentelemetry/api";
import { getLangWatchTracer } from "langwatch";

import type { AggregateType } from "../domain/aggregateType.ts";
import { createTenantId } from "../domain/tenantId.ts";
import type { Event, Projection } from "../domain/types.ts";
import {
  incrementEsFoldPostStoreFailure,
  incrementEsFoldProjectionTotal,
  incrementEsMapProjectionEnqueueTotal,
  incrementEsMapProjectionTotal,
  incrementEsProjectionRebuildTotal,
  incrementEsProjectionTotal,
  incrementEsProjectionSubscriberCollapsedTotal,
  incrementEsProjectionSubscriberTotal,
  incrementEsSubscriberEnqueueTotal,
  incrementEsSubscriberTotal,
  observeEsFoldProjectionDuration,
  observeEsMapProjectionDuration,
  observeEsProjectionDuration,
  observeEsProjectionSubscriberDuration,
  observeEsSubscriberDuration,
  withMetrics,
} from "../metrics.ts";
import type { OwnAggregatesRebuild } from "../pipeline/feature-eventing.ts";
import { DispatchError } from "../queues/dispatchError.ts";
import type { DeduplicationStrategy } from "../queues/index.ts";
import type { LimitedSlots } from "../queues/queue.types.ts";
import {
  executionTargetMatches,
  type ExecutionTarget,
  type RetentionPolicy,
  type RetentionPolicyResolver,
} from "../runtime.types.ts";
import { ConfigurationError, categorizeError, handleError } from "../services/errorHandling.ts";
import type { FailedHandoff, HandoffLaneKind } from "../services/handoff/failedHandoff.ts";
import type { ProjectionSubscriberJob, QueueManager } from "../services/queues/queueManager.ts";
import type { EventAdmission } from "../stores/eventAdmission.types.ts";
import type { EventStoreReadContext } from "../stores/eventStore.types.ts";
import { TIME_LOCAL_AGGREGATE_TYPES } from "../stores/rehydrationWindow.ts";
import type { EventSubscriberDefinition } from "../subscribers/eventSubscriber.types.ts";
import type {
  CompactSubscriberJob,
  SubscriberDispatchDefinition,
} from "../subscribers/subscriber.types.ts";
import { toError } from "../utils/errors.ts";
import { EventUtils } from "../utils/event.utils.ts";
import type { AggregateRefold, AggregateSpan } from "./aggregateRefold.ts";
import { appliedTokenOf } from "./appliedToken.ts";
import { MAX_APPLIED_EVENT_IDS } from "./foldCache/foldCacheEntry.ts";
import type { FoldProjectionDefinition, FoldStateRead } from "./foldProjection.types.ts";
import { FoldProjectionExecutor } from "./foldProjectionExecutor.ts";
import type { MapProjectionDefinition } from "./mapProjection.types.ts";
import { MapProjectionExecutor } from "./mapProjectionExecutor.ts";
import type { ErasedStateContext, ProjectionStoreContext } from "./projectionStoreContext.ts";
import type { ReplayMarkerChecker } from "./replayMarkerCheck.ts";
import {
  type FoldProjectionView,
  type SealedFoldProjection,
  type OpenMapProjection,
  type SealedMapProjection,
  type SealedStateProjection,
  sealFoldProjection,
  sealMapProjection,
  sealStateProjection,
} from "./sealedProjection.ts";
import type { StateProjectionDefinition, StoredProjection } from "./stateProjection.types.ts";
import {
  applyStateEvent,
  orderEvents,
  StateProjectionExecutor,
} from "./stateProjectionExecutor.ts";

/**
 * Default cap on same-aggregate fold events coalesced into one cycle — a pure
 * left-fold, so raising this changes throughput only, never correctness.
 * Opt out via options.coalesceMaxBatch = 1.
 */
export const DEFAULT_FOLD_COALESCE_MAX_BATCH = 500;
const SLOW_PROJECTION_OPERATION_MS = 5_000;

/**
 * Caps event ids in a post-store-failure log line — a coalesced batch can
 * hold up to DEFAULT_FOLD_COALESCE_MAX_BATCH. `eventCount` reports true size.
 */
const MAX_LOGGED_EVENT_IDS = 10;

/**
 * The router only dispatches subscribers on the live event path — the replay
 * service never invokes them. Named so `SubscriberDispatchContext.isReplay`
 * reads as "always false here" rather than a forgotten TODO.
 */
const LIVE_DISPATCH_IS_REPLAY = false;

/**
 * One event paired with the state a subscriber should see for it — lets fold
 * (same state per batch) and map (distinct record per event) dispatch through
 * one path.
 */
type SubscriberDelivery<E extends Event> = { event: E; foldState: unknown };

/** The map handler registered under `handlerName`; a missing one is a wiring fault. */
function getMapHandler<T>(handlerDefs: Record<string, T>, handlerName: string): T {
  const handlerDef = handlerDefs[handlerName];
  if (!handlerDef) {
    throw new ConfigurationError(
      "ProjectionRouter",
      `Map projection handler "${handlerName}" not found`,
      { handlerName },
    );
  }
  return handlerDef;
}

/** One aggregate's events from the event log, as live dispatch sees them. */
export type AggregateHistory<E extends Event> = (params: {
  tenantId: string;
  aggregateId: string;
  occurredAtMs: number;
}) => Promise<readonly E[]>;

/** A lane gone from this build: its recorded hand-off can never be staged, so it retires. */
function laneNotRegistered({ kind, lane }: { kind: HandoffLaneKind; lane: string }): DispatchError {
  return new DispatchError({
    message: `No ${kind} lane "${lane}" is registered on this router; the hand-off retires dead`,
    retryable: false,
  });
}

/** A registered fold whose queue this process has not opened yet: the hand-off waits for it. */
function foldQueueNotReady(lane: string): DispatchError {
  return new DispatchError({
    message: `The fold lane "${lane}" has no queue in this process yet; the hand-off retries`,
    retryable: true,
  });
}

/** Accepted order: by creation time, then by id so equal times stay stable. */
function byAcceptedAt(
  a: { createdAt: number; id: string },
  b: { createdAt: number; id: string },
): number {
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

/** The events one fold takes, in the order its options ask for. */
function foldEventsFor<E extends { type: string; createdAt: number; id: string }>(
  fold: { eventTypes: readonly string[]; options?: { eventOrdering?: string } },
  events: readonly E[],
): E[] {
  const matching =
    fold.eventTypes.length > 0
      ? events.filter((e) => fold.eventTypes.includes(e.type))
      : [...events];
  return fold.options?.eventOrdering === "acceptedAt"
    ? [...matching].toSorted(byAcceptedAt)
    : matching;
}

/** The delivery attempt a queue context carries, when it carries one. */
function deliveryAttemptOf(context: { deliveryAttempt?: number }): { deliveryAttempt?: number } {
  return context.deliveryAttempt !== undefined ? { deliveryAttempt: context.deliveryAttempt } : {};
}

/** A fold ordered by acceptance scores each event by when it was accepted. */
function acceptedAtScore(
  eventOrdering: string | undefined,
): ((event: { createdAt: number }) => number) | undefined {
  return eventOrdering === "acceptedAt" ? (event) => event.createdAt : undefined;
}

/**
 * Registers fold and map projections and dispatches events. Folds enqueue to
 * GroupQueue (per-aggregate ordering); maps enqueue to SimpleQueue (per-event).
 */
export class ProjectionRouter<
  EventType extends Event = Event,
  ProjectionTypes extends Record<string, Projection> = Record<string, Projection>,
> {
  private readonly executionTarget?: ExecutionTarget;
  private readonly replayMarkerChecker?: ReplayMarkerChecker;
  private readonly retentionPolicyResolver?: RetentionPolicyResolver;
  private readonly laneRetentionPolicyResolvers: ReadonlyMap<string, RetentionPolicyResolver>;
  private readonly tracer = getLangWatchTracer("langwatch.event-sourcing.projection-router");
  private readonly logger = createLogger("langwatch:event-sourcing:projection-router");
  private readonly foldExecutor = new FoldProjectionExecutor();
  private readonly stateProjectionExecutor = new StateProjectionExecutor();
  private readonly mapExecutor = new MapProjectionExecutor();

  private readonly foldProjections = new Map<string, SealedFoldProjection<EventType>>();
  private readonly stateProjections = new Map<string, SealedStateProjection<EventType>>();
  private readonly mapProjections = new Map<string, SealedMapProjection<EventType>>();
  private readonly subscribersForFold = new Map<
    string,
    SubscriberDispatchDefinition<EventType>[]
  >();
  private readonly subscribersForMap = new Map<string, SubscriberDispatchDefinition<EventType>[]>();
  private readonly eventSubscribers = new Map<string, EventSubscriberDefinition<EventType>>();

  private readonly aggregateType: AggregateType;
  private readonly pipelineName: string;
  private readonly queueManager: QueueManager<EventType>;
  private readonly aggregateHistory?: AggregateHistory<EventType>;
  private readonly eventAdmission: EventAdmission<EventType> | undefined;

  constructor(options: {
    aggregateType: AggregateType;
    pipelineName: string;
    queueManager: QueueManager<EventType>;
    executionTarget?: ExecutionTarget;
    replayMarkerChecker?: ReplayMarkerChecker;
    retentionPolicyResolver?: RetentionPolicyResolver;
    /** A lane's own resolver, preferred to the router's: a peer lane's host pipeline's (§9). */
    laneRetentionPolicyResolvers?: ReadonlyMap<string, RetentionPolicyResolver>;
    /** One aggregate's leaned events from the log; a state projection rebuilds from it. */
    aggregateHistory?: AggregateHistory<EventType>;
    /** Asked for the events of each projection job as it runs; absent, every event is applied. */
    eventAdmission?: EventAdmission<EventType> | undefined;
  }) {
    this.eventAdmission = options.eventAdmission;
    this.aggregateHistory = options.aggregateHistory;
    this.aggregateType = options.aggregateType;
    this.pipelineName = options.pipelineName;
    this.queueManager = options.queueManager;
    this.executionTarget = options.executionTarget;
    this.replayMarkerChecker = options.replayMarkerChecker;
    this.retentionPolicyResolver = options.retentionPolicyResolver;
    this.laneRetentionPolicyResolvers = options.laneRetentionPolicyResolvers ?? new Map();
  }

  registerFoldProjection<State>(projection: FoldProjectionDefinition<State, EventType>): void {
    if (this.foldProjections.has(projection.name)) {
      throw new ConfigurationError(
        "ProjectionRouter",
        `Fold projection with name "${projection.name}" already registered`,
        { projectionName: projection.name },
      );
    }
    this.assertCoalesceWithinAppliedIdCap(projection);
    this.assertTrustedAbsenceIsTimeLocal(projection);
    this.assertBoundedFallbackRebuilds(projection);
    this.foldProjections.set(projection.name, sealFoldProjection(projection));
  }

  /**
   * A bounded fallback's final miss is not proof the state was never committed, so only a fold
   * that rebuilds from its history on a miss may declare one.
   */
  private assertBoundedFallbackRebuilds<State>(
    projection: FoldProjectionDefinition<State, EventType>,
  ): void {
    if (projection.options?.readWindow?.fallbackLookbackStepsMs === undefined) return;
    if (projection.options.refoldOnStoreMiss === true) return;

    throw new ConfigurationError(
      "ProjectionRouter",
      `Fold projection "${projection.name}" bounds its read-window fallback but does not refold on a store miss: a row older than its widest step would read as absent and the fold would start empty.`,
      { projectionName: projection.name },
    );
  }

  /**
   * `trustAbsentMiss` treats an absent windowed read as proof nothing was
   * committed — only true for aggregate types whose rows never outlive the window.
   */
  private assertTrustedAbsenceIsTimeLocal<State>(
    projection: FoldProjectionDefinition<State, EventType>,
  ): void {
    if (projection.options?.trustAbsentMiss !== true) return;
    if (projection.options.readWindow === undefined) return;
    if (TIME_LOCAL_AGGREGATE_TYPES.has(this.aggregateType)) return;

    throw new ConfigurationError(
      "ProjectionRouter",
      `Fold projection "${projection.name}" trusts an absent windowed read but its aggregate type "${this.aggregateType}" is not time-local: rows of such an aggregate outlive any window width, so an absent read is not proof the state was never committed.`,
      {
        projectionName: projection.name,
        aggregateType: this.aggregateType,
      },
    );
  }

  /**
   * A durable-watermark store's Redis cache trims to `MAX_APPLIED_EVENT_IDS`
   * while ClickHouse doesn't — coalescing at or above that cap lets a
   * cache-hit retry double-count ids surviving only in ClickHouse.
   */
  private assertCoalesceWithinAppliedIdCap<State>(
    projection: FoldProjectionDefinition<State, EventType>,
  ): void {
    const hasDurableWatermark =
      typeof (projection.store as { getWithApplied?: unknown }).getWithApplied === "function";
    if (!hasDurableWatermark) return;

    const effectiveBatch = projection.options?.coalesceMaxBatch ?? DEFAULT_FOLD_COALESCE_MAX_BATCH;
    if (effectiveBatch < MAX_APPLIED_EVENT_IDS) return;

    throw new ConfigurationError(
      "ProjectionRouter",
      `Fold projection "${projection.name}" coalesces up to ${effectiveBatch} events but the applied-id cap is ${MAX_APPLIED_EVENT_IDS}: a coalesced batch larger than the applied-id cap breaks redelivery dedup for durable-watermark folds.`,
      {
        projectionName: projection.name,
        coalesceMaxBatch: effectiveBatch,
        maxAppliedEventIds: MAX_APPLIED_EVENT_IDS,
      },
    );
  }

  registerStateProjection<State>(projection: StateProjectionDefinition<State, EventType>): void {
    if (this.stateProjections.has(projection.name)) {
      throw new ConfigurationError(
        "ProjectionRouter",
        `Projection with name "${projection.name}" already registered`,
        { projectionName: projection.name },
      );
    }
    this.stateProjections.set(projection.name, sealStateProjection(projection));
  }

  registerMapProjection<MapRecord, Own extends Event>(
    projection: MapProjectionDefinition<MapRecord, Own>,
  ): void {
    if (this.mapProjections.has(projection.name)) {
      throw new ConfigurationError(
        "ProjectionRouter",
        `Map projection with name "${projection.name}" already registered`,
        { projectionName: projection.name },
      );
    }
    this.mapProjections.set(
      projection.name,
      sealMapProjection<MapRecord, Own, EventType>(projection),
    );
  }

  registerSubscriber(foldName: string, subscriber: SubscriberDispatchDefinition<EventType>): void {
    if (!this.foldProjections.has(foldName)) {
      throw new ConfigurationError(
        "ProjectionRouter",
        `Cannot register subscriber "${subscriber.name}" on fold "${foldName}" — fold not found`,
        { foldName, subscriberName: subscriber.name },
      );
    }

    const existing = this.subscribersForFold.get(foldName) ?? [];
    existing.push(subscriber);
    this.subscribersForFold.set(foldName, existing);
  }

  registerMapSubscriber(
    mapName: string,
    subscriber: SubscriberDispatchDefinition<EventType>,
  ): void {
    if (!this.mapProjections.has(mapName)) {
      throw new ConfigurationError(
        "ProjectionRouter",
        `Cannot register subscriber "${subscriber.name}" on map "${mapName}" — map not found`,
        { mapName, subscriberName: subscriber.name },
      );
    }

    const existing = this.subscribersForMap.get(mapName) ?? [];
    existing.push(subscriber);
    this.subscribersForMap.set(mapName, existing);
  }

  registerEventSubscriber(subscriber: EventSubscriberDefinition<EventType>): void {
    if (this.eventSubscribers.has(subscriber.name)) {
      throw new ConfigurationError(
        "ProjectionRouter",
        `Event subscriber "${subscriber.name}" already registered`,
        { subscriberName: subscriber.name },
      );
    }
    const coalesceMaxBatch = subscriber.options?.coalesceMaxBatch ?? 1;
    if (!subscriber.handleBatch && coalesceMaxBatch > 1) {
      throw new ConfigurationError(
        "ProjectionRouter",
        `Event subscriber "${subscriber.name}" coalesces up to ${coalesceMaxBatch} events but declares no handleBatch`,
        { subscriberName: subscriber.name, coalesceMaxBatch },
      );
    }
    this.eventSubscribers.set(subscriber.name, subscriber);
  }

  /** Register queued processors for live event-only subscribers. */
  initializeSubscriberQueues(): void {
    if (this.eventSubscribers.size === 0) return;

    const subscriberDefs: Record<
      string,
      {
        name: string;
        handler: { handle: (event: EventType) => Promise<void> };
        options: {
          eventTypes: readonly string[];
          delay?: number;
          scoreFn?: (event: EventType) => number;
          deduplication?: DeduplicationStrategy<EventType>;
          groupKeyFn?: (event: EventType) => string;
          coalesceMaxBatch?: number;
          onExhausted?: ExhaustedOutcome;
          limitedSlots?: LimitedSlots;
          spanAttributes: (event: EventType) => Record<string, string | number | boolean>;
        };
      }
    > = {};

    for (const [name, subscriber] of this.eventSubscribers) {
      subscriberDefs[name] = {
        name,
        handler: {
          handle: (event) => this.handleSubscriber(subscriber, event),
        },
        options: {
          eventTypes: subscriber.eventTypes,
          delay: subscriber.options?.delay,
          scoreFn: subscriber.options?.scoreFn,
          deduplication: subscriber.options?.deduplication,
          groupKeyFn: subscriber.options?.groupKeyFn,
          coalesceMaxBatch: subscriber.options?.coalesceMaxBatch,
          onExhausted: subscriber.options?.onExhausted,
          limitedSlots: subscriber.options?.limitedSlots,
          spanAttributes: (event) => ({
            "subscriber.name": name,
            "event.type": event.type,
            "event.id": event.id,
            "event.aggregate_id": String(event.aggregateId),
            "tenant.id": String(event.tenantId),
          }),
        },
      };
    }

    this.queueManager.initializeSubscriberQueues(
      subscriberDefs,
      async (subscriberName, event, context) => {
        const subscriber = this.registeredEventSubscriber(subscriberName);
        await this.handleSubscriber(subscriber, event, deliveryAttemptOf(context));
      },
      async (subscriberName, events, context) => {
        const subscriber = this.registeredEventSubscriber(subscriberName);
        const handleBatch = subscriber.handleBatch;
        if (!handleBatch) {
          throw new ConfigurationError(
            "ProjectionRouter",
            `Event subscriber "${subscriberName}" was handed a batch but declares no handleBatch`,
            { subscriberName },
          );
        }
        await this.handleSubscriberBatch({ subscriber, handleBatch, events, context });
      },
    );
  }

  private registeredEventSubscriber(subscriberName: string): EventSubscriberDefinition<EventType> {
    const subscriber = this.eventSubscribers.get(subscriberName);
    if (!subscriber) {
      throw new ConfigurationError(
        "ProjectionRouter",
        `Event subscriber "${subscriberName}" not found`,
        { subscriberName },
      );
    }
    return subscriber;
  }

  private subscriberQueueDefinitions({
    subscribersByParent,
    parentType,
  }: {
    subscribersByParent: Map<string, SubscriberDispatchDefinition<EventType>[]>;
    parentType: "fold" | "map";
  }) {
    const definitions = [];
    for (const [parentProjection, subscribers] of subscribersByParent) {
      for (const subscriber of subscribers) {
        if (this.isSubscriberExcluded(subscriber)) continue;
        definitions.push({
          name: subscriber.name,
          parentProjection,
          parentType,
          handler: { handle: this.subscriberJobHandler(subscriber) },
          readsCompactJobs: subscriber.compactJob !== undefined,
          ...this.compactJobStage(subscriber),
          groupKeyFn: subscriber.options?.groupKeyFn,
          options: {
            disabled: subscriber.options?.disabled,
            delay: subscriber.options?.delay,
            onExhausted: subscriber.options?.onExhausted,
            deduplication:
              subscriber.options?.deduplication ??
              (subscriber.options?.makeJobId
                ? {
                    makeId: subscriber.options.makeJobId,
                    ttlMs: subscriber.options.ttl,
                  }
                : undefined),
          },
        });
      }
    }
    return definitions;
  }

  /** Runs one queued subscriber job: a full body goes to `handle`, a compact one to its reader. */
  private subscriberJobHandler(subscriber: SubscriberDispatchDefinition<EventType>) {
    return async (payload: ProjectionSubscriberJob<EventType>) => {
      const tenantId = payload.event.tenantId;
      const aggregateId = String(payload.event.aggregateId);
      if ("foldState" in payload) {
        await subscriber.handle(payload.event, {
          tenantId,
          aggregateId,
          foldState: payload.foldState,
          isReplay: LIVE_DISPATCH_IS_REPLAY,
        });
        return;
      }
      // The lane's parse refuses a compact body for a subscriber that reads none,
      // so reaching here without a reader fails the job rather than dropping it.
      if (!subscriber.compactJob) {
        throw new ConfigurationError(
          "ProjectionRouter",
          `Event subscriber "${subscriber.name}" received a compact job but reads none`,
          { subscriberName: subscriber.name },
        );
      }
      await subscriber.compactJob.handle(payload.job, { tenantId, aggregateId });
    };
  }

  /** A subscriber queueing compact bodies stages each delivery into its identity and job body. */
  private compactJobStage(subscriber: SubscriberDispatchDefinition<EventType>): {
    stage?: (payload: { event: EventType; foldState: unknown }) => CompactSubscriberJob;
  } {
    const compactJob = subscriber.compactJob;
    if (!compactJob?.stageOnSend) return {};
    return {
      stage: ({ event, foldState }) => ({
        event: {
          id: event.id,
          aggregateId: event.aggregateId,
          aggregateType: event.aggregateType,
          tenantId: event.tenantId,
          createdAt: event.createdAt,
          occurredAt: event.occurredAt,
          type: event.type,
        },
        job: compactJob.stage(event, this.buildSubscriberDispatchContext({ event, foldState })),
      }),
    };
  }

  /**
   * Initialize queue processors for projection subscribers.
   * Each subscriber gets a SimpleQueue for async dispatch.
   */
  initializeProjectionSubscriberQueues(): void {
    if (this.subscribersForFold.size === 0 && this.subscribersForMap.size === 0) return;

    const subscriberDefs: Parameters<
      typeof this.queueManager.initializeProjectionSubscriberQueues
    >[0] = {};

    for (const def of [
      ...this.subscriberQueueDefinitions({
        subscribersByParent: this.subscribersForFold,
        parentType: "fold",
      }),
      ...this.subscriberQueueDefinitions({
        subscribersByParent: this.subscribersForMap,
        parentType: "map",
      }),
    ]) {
      subscriberDefs[def.name] = def;
    }

    this.queueManager.initializeProjectionSubscriberQueues(
      subscriberDefs,
      async (subscriberName, payload, _context) => {
        const subscriberDef = subscriberDefs[subscriberName];
        if (!subscriberDef) {
          throw new ConfigurationError(
            "ProjectionRouter",
            `Subscriber "${subscriberName}" not found`,
            { subscriberName },
          );
        }
        await withMetrics({
          fn: () => subscriberDef.handler.handle(payload),
          onComplete: (ms) => {
            incrementEsProjectionSubscriberTotal(this.pipelineName, subscriberName, "completed");
            observeEsProjectionSubscriberDuration(this.pipelineName, subscriberName, ms);
          },
          onFail: (ms) => {
            incrementEsProjectionSubscriberTotal(this.pipelineName, subscriberName, "failed");
            observeEsProjectionSubscriberDuration(this.pipelineName, subscriberName, ms);
          },
        });
      },
    );
  }

  /**
   * Shares the fold executor's pure load/apply/store mechanics, but never
   * wires history loaders or dispatches subscribers from the resulting state.
   */
  initializeStateProjectionQueues(): void {
    if (this.stateProjections.size === 0) return;

    const projectionDefs: Record<
      string,
      {
        name: string;
        groupKeyFn?: (event: EventType) => string;
        scoreFn?: (event: EventType) => number;
        coalesceMaxBatch?: number;
        options?: { disabled?: boolean };
      }
    > = {};

    for (const [name, { definition: projection }] of this.stateProjections) {
      projectionDefs[name] = {
        name,
        groupKeyFn: projection.key,
        // Score by createdAt so delivery order agrees with the state
        // executor's (createdAt, id) cursor — otherwise the staleness guard
        // can drop an earlier-appended event still queued behind a later one.
        scoreFn: (event) => event.createdAt,
        coalesceMaxBatch: projection.options?.coalesceMaxBatch ?? 1,
        options: projection.options,
      };
    }

    this.queueManager.initializeStateProjectionQueues({
      projections: projectionDefs,
      onEvent: async (projectionName, event, context) => {
        const projection = this.stateProjections.get(projectionName);
        if (!projection) {
          throw new ConfigurationError(
            "ProjectionRouter",
            `Projection "${projectionName}" not found`,
            { projectionName },
          );
        }
        await projection.open((definition) =>
          this.processStateProjectionEvents({
            projectionName,
            projection: definition,
            events: [event],
            context,
          }),
        );
      },
      onEventBatch: async (projectionName, events, context) => {
        const projection = this.stateProjections.get(projectionName);
        if (!projection) {
          throw new ConfigurationError(
            "ProjectionRouter",
            `Projection "${projectionName}" not found`,
            { projectionName },
          );
        }
        await projection.open((definition) =>
          this.processStateProjectionEvents({
            projectionName,
            projection: definition,
            events,
            context,
          }),
        );
      },
      onRebuild: (projectionName, missed, context) =>
        this.rebuildState({ projectionName, missed, context }),
    });
  }

  /**
   * Initialize queue processors for fold projections.
   * Each fold projection gets a GroupQueue that processes events incrementally.
   */
  initializeFoldQueues(): void {
    if (this.foldProjections.size === 0) return;

    const projectionDefs: Record<
      string,
      {
        name: string;
        groupKeyFn?: (event: EventType) => string;
        scoreFn?: (event: EventType) => number;
        coalesceMaxBatch?: number;
        onExhausted?: ExhaustedOutcome;
        limitedSlots?: LimitedSlots;
        options?: { disabled?: boolean };
      }
    > = {};

    for (const [name, { definition: fold }] of this.foldProjections) {
      projectionDefs[name] = {
        name,
        groupKeyFn: fold.key,
        scoreFn: acceptedAtScore(fold.options?.eventOrdering),
        // Coalesces a backed-up group into one load/apply/store cycle — safe
        // since a pure left-fold gives the same result either way, and
        // subscribers still fire per event, just observing the final batch
        // state. Opt out via options.coalesceMaxBatch = 1.
        coalesceMaxBatch: fold.options?.coalesceMaxBatch ?? DEFAULT_FOLD_COALESCE_MAX_BATCH,
        onExhausted: fold.options?.onExhausted,
        limitedSlots: fold.options?.limitedSlots,
        options: fold.options,
      };
    }

    this.queueManager.initializeProjectionQueues({
      projections: projectionDefs,
      onEvent: async (projectionName, triggerEvent, context) => {
        const fold = this.getFoldProjection(projectionName);

        await fold.open((definition) =>
          this.processFoldProjectionEvent({
            projectionName,
            fold: definition,
            event: triggerEvent,
            context: {
              tenantId: triggerEvent.tenantId,
              ...deliveryAttemptOf(context),
            },
          }),
        );
      },
      onEventBatch: async (projectionName, events, context) => {
        const fold = this.getFoldProjection(projectionName);

        await fold.open((definition) =>
          this.processFoldProjectionBatch({
            projectionName,
            fold: definition,
            events,
            context: {
              tenantId: events[0]!.tenantId,
              ...deliveryAttemptOf(context),
              // A bisected sub-batch after the first commit of its dispatch: the
              // fold commit must extend the applied-id set, not replace it
              // (#6578). Dropping this here silently re-enables the double-apply
              // this chain exists to prevent.
              ...(context.isDeliveryContinuation !== undefined
                ? { isDeliveryContinuation: context.isDeliveryContinuation }
                : {}),
            },
          }),
        );
      },
      onRebuild: (projectionName, missed, context) =>
        this.rebuildFold({ projectionName, missed: [missed], context }),
      onRebuildBatch: (projectionName, missed, context) =>
        this.rebuildFold({ projectionName, missed, context }),
      onRefold: (projectionName, job) => this.refoldFold({ projectionName, job }),
      onHistoryRebuild: (projectionName, { events, firstAtMs, lastAtMs }, context) =>
        this.rebuildFold({
          projectionName,
          missed: events,
          context,
          span: { firstAtMs, lastAtMs },
        }),
    });
  }

  /**
   * Refolds these aggregates on every fold lane keyed by aggregate after an erasure (ADR-217 §12):
   * queued, each runs in its aggregate's group behind the fold jobs already there; with no queues,
   * inline. Keyed folds (many aggregates per row) are left; a lane with no loader refuses by name.
   */
  async refoldAggregates({
    tenantId,
    aggregateIds,
    erasureId,
    erasedFrom,
  }: OwnAggregatesRebuild): Promise<void> {
    if (aggregateIds.length === 0) return;
    const jobs = aggregateIds.map((aggregateId) => ({
      tenantId,
      aggregateType: this.aggregateType,
      aggregateId,
      erasureId,
      ...(erasedFrom && { erased: erasedFrom(aggregateId) }),
    }));
    for (const [projectionName, { definition: fold }] of this.foldProjections) {
      if (fold.key || fold.options?.disabled) continue;
      if (!fold.eventLoader) {
        throw new ConfigurationError(
          "ProjectionRouter.refoldAggregates",
          `Fold "${projectionName}" has no event loader, so it cannot refold an aggregate.`,
        );
      }
      const queue = this.queueManager.getRefoldQueue(projectionName);
      if (queue) {
        await queue.sendBatch(jobs);
        continue;
      }
      for (const job of jobs) await this.refoldFold({ projectionName, job });
    }
  }

  /** The refold job: the aggregate's remaining history, folded from init, or its row deleted. */
  private async refoldFold({
    projectionName,
    job,
  }: {
    projectionName: string;
    job: AggregateRefold;
  }): Promise<void> {
    const retentionPolicy = await this.resolveRetention({
      projectionName,
      tenantId: job.tenantId,
    });
    const context: ErasedStateContext = {
      aggregateId: job.aggregateId,
      tenantId: createTenantId(job.tenantId),
      retentionPolicy,
      erasureId: job.erasureId,
      erased: job.erased,
    };
    await this.getFoldProjection(projectionName).open(async (fold) => {
      const { refolded } = await this.foldExecutor.refoldRemaining(fold, context);
      this.logger.info(
        { projectionName, tenantId: job.tenantId, aggregateId: job.aggregateId, refolded },
        refolded === 0
          ? "Deleted a folded state with no events left after an erasure"
          : "Refolded an aggregate after an erasure",
      );
    });
  }

  /**
   * Initialize queue processors for map projections.
   */
  private getFoldProjection(projectionName: string) {
    const fold = this.foldProjections.get(projectionName);
    if (!fold) {
      throw new ConfigurationError(
        "ProjectionRouter",
        `Fold projection "${projectionName}" not found`,
        { projectionName },
      );
    }
    return fold;
  }

  initializeMapQueues(): void {
    if (this.mapProjections.size === 0) return;

    const handlerDefs: Record<
      string,
      {
        name: string;
        handler: {
          handle: (event: EventType) => Promise<void>;
          handleBatch: (events: EventType[]) => Promise<void>;
        };
        options: Parameters<
          QueueManager<EventType>["initializeHandlerQueues"]
        >[0][string]["options"];
      }
    > = {};

    for (const [name, { definition: mapProj, open: openMap }] of this.mapProjections) {
      handlerDefs[name] = {
        name,
        handler: {
          handle: (event: EventType) => this.executeInlineMapProjection({ name, openMap, event }),
          handleBatch: (events: EventType[]) => this.handleMapBatch({ name, openMap, events }),
        },
        options: {
          eventTypes: mapProj.eventTypes as readonly string[],
          concurrency: mapProj.options?.concurrency,
          disabled: mapProj.options?.disabled,
          groupKeyFn: ownMapGroupKey(openMap),
          coalesceMaxBatch: mapProj.options?.coalesceMaxBatch,
          onExhausted: mapProj.options?.onExhausted,
          limitedSlots: mapProj.options?.limitedSlots,
        },
      };
    }

    this.queueManager.initializeHandlerQueues(
      handlerDefs,
      async (handlerName, event, _context) => {
        await getMapHandler(handlerDefs, handlerName).handler.handle(event);
      },
      async (handlerName, events, _context) => {
        await getMapHandler(handlerDefs, handlerName).handler.handleBatch(events);
      },
    );
  }

  /** One outcome per applied event, then one duration for the whole call. */
  private recordMapMetrics({
    name,
    status,
    count,
    durationMs,
  }: {
    name: string;
    status: "completed" | "failed";
    count: number;
    durationMs: number;
  }): void {
    for (let i = 0; i < count; i++) {
      incrementEsMapProjectionTotal({
        pipelineName: this.pipelineName,
        projectionName: name,
        status,
      });
    }
    observeEsMapProjectionDuration({
      pipelineName: this.pipelineName,
      projectionName: name,
      durationMs,
    });
  }

  private async handleMapBatch({
    name,
    openMap,
    events,
  }: {
    name: string;
    openMap: SealedMapProjection<EventType>["open"];
    events: EventType[];
  }): Promise<void> {
    const toApply = await this.eventsToApply({ projectionName: name, events });
    if (toApply.length === 0) return;

    const firstContext = await this.buildStoreContext({ projectionName: name, event: toApply[0]! });
    const contextFor = (event: EventType) => ({
      ...firstContext,
      aggregateId: String(event.aggregateId),
      // Per-event tenantId keeps the executor's cross-tenant guard honest.
      tenantId: event.tenantId,
    });
    const count = toApply.length;
    const mapped = await withMetrics({
      fn: () =>
        executeOwnMapBatch({ executor: this.mapExecutor, openMap, events: toApply, contextFor }),
      onComplete: (ms) =>
        this.recordMapMetrics({ name, status: "completed", count, durationMs: ms }),
      onFail: (ms) => this.recordMapMetrics({ name, status: "failed", count, durationMs: ms }),
    });

    const mapSubscribers = this.subscribersForMap.get(name);
    if (mapSubscribers && mapSubscribers.length > 0) {
      // One dispatch for the whole batch: per-event dispatch would put each
      // send in its own call, so the collapse-by-job-id never saw more than one.
      await this.dispatchToSubscribers({
        projectionName: name,
        subscribers: mapSubscribers,
        deliveries: mapped.map(({ event, record }) => ({ event, foldState: record })),
      });
    }
  }

  /**
   * Stages events onto every matching lane. A lane that cannot be staged is
   * answered, never thrown, so the caller records it for a durable re-drive.
   */
  async dispatch(
    events: readonly EventType[],
    context: EventStoreReadContext<EventType>,
  ): Promise<FailedHandoff<EventType>[]> {
    return this.tracer.withActiveSpan(
      "ProjectionRouter.dispatch",
      {
        kind: SpanKind.INTERNAL,
        attributes: {
          "aggregate.type": this.aggregateType,
          "event.count": events.length,
          "tenant.id": context.tenantId,
          "fold.count": this.foldProjections.size,
          "state_projection.count": this.stateProjections.size,
          "map.count": this.mapProjections.size,
          "subscriber.count": this.eventSubscribers.size,
        },
      },
      async () => {
        EventUtils.validateTenantId(context, "ProjectionRouter.dispatch");
        // Subscribers receive the same committed event envelope and are not
        // coupled to either projection's state or completion.
        return [
          ...(await this.dispatchToFoldProjections(events, context)),
          ...(await this.dispatchToStateProjections(events, context)),
          ...(await this.dispatchToMapProjections(events)),
          ...(await this.dispatchToEventSubscribers(events)),
        ];
      },
    );
  }

  /**
   * Stages one recorded event again onto the one lane that missed it, and
   * throws when it still cannot, so the hand-off outbox retries it.
   */
  async redeliver({
    kind,
    lane,
    event,
  }: {
    kind: HandoffLaneKind;
    lane: string;
    event: EventType;
  }): Promise<void> {
    if (kind === "map") return this.redeliverToMap({ lane, event });
    if (kind === "subscriber") return this.redeliverToSubscriber({ lane, event });
    if (kind === "fold" && this.foldAcceptsResend(lane)) {
      return this.redeliverToFold({ lane, event });
    }
    return this.requestRebuild({ kind, lane, event });
  }

  /** A keyed fold that declared a repeated event harmless takes the single event again. */
  private foldAcceptsResend(lane: string): boolean {
    const fold = this.foldProjections.get(lane)?.definition;
    return Boolean(fold?.key && fold.options?.resendOnRedelivery);
  }

  /** Re-sends one missed event onto a fold's live lane, the way a fresh dispatch stages it. */
  private async redeliverToFold({
    lane,
    event,
  }: {
    lane: string;
    event: EventType;
  }): Promise<void> {
    const entry = this.foldProjections.get(lane);
    if (!entry) throw laneNotRegistered({ kind: "fold", lane });
    if (entry.definition.options?.disabled) return;
    if (!this.foldEnqueueAccepts({ fold: entry.definition, name: lane, event })) return;
    if (this.queueManager.hasProjectionQueues()) {
      const queue = this.queueManager.getProjectionQueue(lane);
      if (!queue) throw foldQueueNotReady(lane);
      await queue.sendBatch([event]);
      return;
    }
    const context = { tenantId: event.tenantId };
    await entry.open((fold) =>
      this.processFoldProjectionEvent({ projectionName: lane, fold, event, context }),
    );
  }

  /**
   * A late single event would double-count an accumulating fold and fall behind
   * a state projection's cursor, so the lane rebuilds the aggregate instead, as
   * a job in the aggregate's own ordered lane that no live event can race.
   */
  private async requestRebuild({
    kind,
    lane,
    event,
  }: {
    kind: "fold" | "state";
    lane: string;
    event: EventType;
  }): Promise<void> {
    this.assertRebuildable({ kind, lane, aggregateId: String(event.aggregateId) });
    const queue = this.queueManager.getRebuildQueue({ kind, projectionName: lane });
    if (queue) {
      await queue.send(event);
      return;
    }
    const context = { tenantId: event.tenantId };
    if (kind === "fold") await this.rebuildFold({ projectionName: lane, missed: [event], context });
    else await this.rebuildState({ projectionName: lane, missed: event, context });
  }

  /**
   * Rebuilds the folds of the aggregates in `spans` from the log, each in its own ordered lane.
   * Each takes every event given of its aggregate, so one the log does not show yet is folded in.
   */
  async rebuildAggregatesOf({
    events,
    spans,
  }: {
    events: readonly EventType[];
    spans: ReadonlyMap<string, AggregateSpan>;
  }): Promise<void> {
    for (const [lane, { definition: fold }] of this.foldProjections) {
      if (fold.options?.disabled) continue;
      const taken = foldEventsFor(fold, events).filter((event) =>
        this.foldEnqueueAccepts({ fold, name: lane, event }),
      );
      for (const [aggregateId, span] of spans) {
        const missed = taken.filter((event) => event.aggregateId === aggregateId);
        await this.requestHistoryRebuild({ lane, missed, span });
      }
    }
  }

  private async requestHistoryRebuild({
    lane,
    missed,
    span,
  }: {
    lane: string;
    missed: EventType[];
    span: AggregateSpan;
  }): Promise<void> {
    const [first] = missed;
    if (!first) return;
    const { tenantId, aggregateType, aggregateId } = first;
    this.assertRebuildable({ kind: "fold", lane, aggregateId });
    const queue = this.queueManager.getHistoryRebuildQueue(lane);
    if (queue) {
      await queue.send({ tenantId, aggregateType, aggregateId, ...span, events: missed });
      return;
    }
    await this.rebuildFold({ projectionName: lane, missed, context: { tenantId }, span });
  }

  private assertRebuildable({
    kind,
    lane,
    aggregateId,
  }: {
    kind: "fold" | "state";
    lane: string;
    aggregateId: string;
  }): void {
    const blocker =
      kind === "fold" ? this.foldRebuildBlocker(lane) : this.stateRebuildBlocker(lane);
    if (!blocker) return;
    throw new DispatchError({
      message: `The ${kind} lane "${lane}" cannot rebuild aggregate ${aggregateId}: ${blocker}`,
      retryable: false,
    });
  }

  /** Why one aggregate's history cannot rebuild this fold, if it cannot. */
  private foldRebuildBlocker(lane: string): string | undefined {
    const fold = this.foldProjections.get(lane)?.definition;
    if (!fold) return "the lane is not registered";
    if (fold.key) return "it keys state across aggregates";
    if (!fold.eventLoader) return "it has no event loader";
    return undefined;
  }

  /** Why one aggregate's history cannot rebuild this state projection, if it cannot. */
  private stateRebuildBlocker(lane: string): string | undefined {
    const projection = this.stateProjections.get(lane)?.definition;
    if (!projection) return "the lane is not registered";
    if (projection.key) return "it keys state across aggregates";
    if (!this.aggregateHistory) return "no event log is wired";
    return undefined;
  }

  /** The fold rebuild job: one aggregate's whole history, folded from init for all it missed. */
  private async rebuildFold({
    projectionName,
    missed,
    context,
    span,
  }: {
    projectionName: string;
    missed: EventType[];
    context: EventStoreReadContext<EventType>;
    /** Given for events a history command brought in: old ones, so subscribers hear of one. */
    span?: AggregateSpan;
  }): Promise<void> {
    await this.getFoldProjection(projectionName).open(async (fold) => {
      const kept = await this.eventsToApply({ projectionName, events: missed });
      const events = kept.toSorted((a, b) => a.occurredAt - b.occurredAt);
      const [first] = events;
      if (!first) return;
      const storeContext = await this.buildStoreContext({
        projectionName,
        event: first,
        deliveryAttempt: context.deliveryAttempt,
      });
      const foldState = await this.foldExecutor.rebuildBatch(
        fold,
        { missed: events, span },
        storeContext,
      );
      const told = span ? [first] : events;
      await this.dispatchSubscribersAfterStore({ projectionName, events: told, foldState });
    });
  }

  /** The state rebuild job: the aggregate's whole history, applied from init. */
  private async rebuildState({
    projectionName,
    missed,
    context,
  }: {
    projectionName: string;
    missed: EventType;
    context: EventStoreReadContext<EventType>;
  }): Promise<void> {
    const entry = this.stateProjections.get(projectionName);
    if (!entry) throw laneNotRegistered({ kind: "state", lane: projectionName });
    await entry.open((projection) =>
      this.rebuildStateProjection({ projectionName, projection, missed, context }),
    );
  }

  private async rebuildStateProjection<State>({
    projectionName,
    projection,
    missed,
    context,
  }: {
    projectionName: string;
    projection: StateProjectionDefinition<State, EventType>;
    missed: EventType;
    context: EventStoreReadContext<EventType>;
  }): Promise<void> {
    if (!this.aggregateHistory) throw laneNotRegistered({ kind: "state", lane: projectionName });
    const kept = await this.eventsToApply({ projectionName, events: [missed] });
    if (kept.length === 0) return;
    incrementEsProjectionRebuildTotal({
      projectionKind: "state",
      projectionName,
      reason: "missed_handoff",
    });
    const logged = await this.aggregateHistory({
      tenantId: missed.tenantId,
      aggregateId: String(missed.aggregateId),
      occurredAtMs: missed.occurredAt,
    });
    // A history read keeps the first row per idempotency key. A re-send under a held key is in
    // the log, but the read returns an earlier copy until a merge in the same weekly partition
    // keeps the newer row, and across partitions it never does. Waiting for the re-send's own id
    // could then never end, so a held key counts as the log holding it, and the missed event is
    // folded in at its own position: the rebuild writes what the live lane would have.
    const held = logged.some((event) => event.id === missed.id);
    const missedToken = appliedTokenOf(missed);
    if (!held && !logged.some((event) => appliedTokenOf(event) === missedToken)) {
      throw new Error(`The log does not yet hold missed event ${missed.id}; retrying the rebuild`);
    }
    const events = held ? logged : [...logged, missed];
    // No erasure refolds a state row, so a refused event of the history stays out of it here.
    const admitted = this.eventAdmission
      ? await this.eventAdmission({ tenantId: String(missed.tenantId), events })
      : events;
    let latest: StoredProjection<State> | null = null;
    for (const event of orderEvents([...admitted])) {
      latest = applyStateEvent({ projection, latest, event });
    }
    if (!latest) return;
    const storeContext = await this.buildStoreContext({
      projectionName,
      event: missed,
      deliveryAttempt: context.deliveryAttempt,
    });
    await projection.store.store(latest, storeContext);
  }

  private async redeliverToMap({ lane, event }: { lane: string; event: EventType }): Promise<void> {
    const entry = this.mapProjections.get(lane);
    if (!entry) throw laneNotRegistered({ kind: "map", lane });
    if (entry.definition.options?.disabled) return;
    const failures = this.queueManager.hasHandlerQueues()
      ? await this.queueMapBatch({ name: lane, entry, events: [event] })
      : await this.inlineMapEvent({
          name: lane,
          mapProj: entry.definition,
          openMap: entry.open,
          event,
        });
    const [failure] = failures;
    if (failure) throw failure.error;
  }

  private async redeliverToSubscriber({
    lane,
    event,
  }: {
    lane: string;
    event: EventType;
  }): Promise<void> {
    const subscriber = this.eventSubscribers.get(lane);
    if (!subscriber) throw laneNotRegistered({ kind: "subscriber", lane });
    if (subscriber.options?.disabled) return;
    await this.deliverToSubscriber({
      name: lane,
      subscriber,
      event,
      queued: this.queueManager.hasSubscriberQueues(),
    });
  }

  private async dispatchToFoldProjections(
    events: readonly EventType[],
    context: EventStoreReadContext<EventType>,
  ): Promise<FailedHandoff<EventType>[]> {
    if (this.foldProjections.size === 0) return [];
    return this.queueManager.hasProjectionQueues()
      ? this.queueFoldBatches(events)
      : this.processFoldsInline(events, context);
  }

  /** Async dispatch via queues, one batch per fold. */
  private async queueFoldBatches(
    events: readonly EventType[],
  ): Promise<FailedHandoff<EventType>[]> {
    const failures: FailedHandoff<EventType>[] = [];
    for (const [projectionName, { definition: fold }] of this.foldProjections) {
      const filtered = foldEventsFor(fold, events).filter((event) =>
        this.foldEnqueueAccepts({ fold, name: projectionName, event }),
      );
      if (filtered.length === 0) continue;

      const queueProcessor = this.queueManager.getProjectionQueue(projectionName);
      if (!queueProcessor) continue;
      try {
        await queueProcessor.sendBatch(filtered);
      } catch (error) {
        this.logDispatchFailure({
          error,
          fields: {
            projectionName,
            tenantId: filtered[0]?.tenantId,
            eventCount: filtered.length,
          },
          message: "Failed to dispatch batch of events to fold projection queue",
        });
        failures.push({
          kind: "fold",
          lane: projectionName,
          events: filtered,
          error: toError(error),
        });
      }
    }
    return failures;
  }

  /** Inline sync processing, event by event across every fold. */
  private async processFoldsInline(
    events: readonly EventType[],
    context: EventStoreReadContext<EventType>,
  ): Promise<FailedHandoff<EventType>[]> {
    const failures: FailedHandoff<EventType>[] = [];
    for (const event of events) {
      for (const [projectionName, { definition: fold, open: openFold }] of this.foldProjections) {
        if (fold.eventTypes.length > 0 && !fold.eventTypes.includes(event.type)) continue;
        if (!this.foldEnqueueAccepts({ fold, name: projectionName, event })) continue;
        try {
          await openFold((definition) =>
            this.processFoldProjectionEvent({ projectionName, fold: definition, event, context }),
          );
        } catch (error) {
          const category = categorizeError(error);
          handleError({
            error,
            category,
            logger: this.logger,
            context: {
              projectionName,
              aggregateId: String(event.aggregateId),
              tenantId: context.tenantId,
            },
          });
          failures.push({
            kind: "fold",
            lane: projectionName,
            events: [event],
            error: toError(error),
          });
        }
      }
    }
    return failures;
  }

  private async sendToStateProjection<State>({
    name,
    projection,
    matching,
    context,
    queued,
  }: {
    name: string;
    projection: StateProjectionDefinition<State, EventType>;
    matching: EventType[];
    context: EventStoreReadContext<EventType>;
    queued: boolean;
  }): Promise<void> {
    if (queued) {
      const queue = this.queueManager.getStateProjectionQueue(name);
      if (queue) {
        await queue.sendBatch(matching);
        return;
      }
    }

    for (const event of matching) {
      await this.processStateProjectionEvents({
        projectionName: name,
        projection,
        events: [event],
        context,
      });
    }
  }

  private async dispatchToStateProjections(
    events: readonly EventType[],
    context: EventStoreReadContext<EventType>,
  ): Promise<FailedHandoff<EventType>[]> {
    const queued = this.queueManager.hasStateProjectionQueues();
    const failures: FailedHandoff<EventType>[] = [];

    for (const [name, { definition: projection, open: openProjection }] of this.stateProjections) {
      const matching =
        projection.eventTypes.length === 0
          ? [...events]
          : events.filter((event) => projection.eventTypes.includes(event.type));
      if (matching.length === 0) continue;

      try {
        await openProjection((definition) =>
          this.sendToStateProjection({ name, projection: definition, matching, context, queued }),
        );
      } catch (error) {
        this.logDispatchFailure({
          error,
          fields: {
            projectionName: name,
            tenantId: matching[0]?.tenantId,
            eventCount: matching.length,
          },
          message: "State projection dispatch failed",
        });
        failures.push({ kind: "state", lane: name, events: matching, error: toError(error) });
      }
    }
    return failures;
  }

  /**
   * The inline path's execute for one map projection, minus its error seam:
   * the replay-marker gate, the metered execute, and the subscriber dispatch
   * that a produced record earns.
   */
  private async executeInlineMapProjection({
    name,
    openMap,
    event,
  }: {
    name: string;
    openMap: OpenMapProjection<EventType>;
    event: EventType;
  }): Promise<void> {
    const toApply = await this.eventsToApply({ projectionName: name, events: [event] });
    if (toApply.length === 0) return;

    const storeContext = await this.buildStoreContext({ projectionName: name, event });
    const record = await withMetrics({
      fn: () =>
        executeOwnMapEvent({
          executor: this.mapExecutor,
          openMap,
          event,
          context: storeContext,
        }),
      onComplete: (ms) =>
        this.recordMapMetrics({ name, status: "completed", count: 1, durationMs: ms }),
      onFail: (ms) => this.recordMapMetrics({ name, status: "failed", count: 1, durationMs: ms }),
    });

    const mapSubscribers = this.subscribersForMap.get(name);
    if (record !== null && mapSubscribers && mapSubscribers.length > 0) {
      await this.dispatchToSubscribers({
        projectionName: name,
        subscribers: mapSubscribers,
        deliveries: [{ event, foldState: record }],
      });
    }
  }

  private async dispatchToMapProjections(
    events: readonly EventType[],
  ): Promise<FailedHandoff<EventType>[]> {
    return this.queueManager.hasHandlerQueues()
      ? this.queueMapBatches(events)
      : this.processMapsInline(events);
  }

  /** The events one map projection queues, and how many its enqueue filter declined. */
  private async mapEventsToQueue({
    name,
    mapProj,
    openMap,
    events,
  }: {
    name: string;
    mapProj: SealedMapProjection<EventType>["definition"];
    openMap: OpenMapProjection<EventType>;
    events: readonly EventType[];
  }): Promise<{ accepted: EventType[]; declined: number }> {
    const accepted: EventType[] = [];
    let declined = 0;
    for (const event of events) {
      if (mapProj.eventTypes.length > 0 && !mapProj.eventTypes.includes(event.type)) continue;
      if (!this.mapEnqueueAccepts({ openMap, name, event })) {
        declined++;
        continue;
      }
      accepted.push(event);
    }
    return { accepted, declined };
  }

  /** Async dispatch via queues, one batch per map handler. */
  private async queueMapBatches(events: readonly EventType[]): Promise<FailedHandoff<EventType>[]> {
    const failures: FailedHandoff<EventType>[] = [];
    for (const [name, entry] of this.mapProjections) {
      if (entry.definition.options?.disabled) continue;
      failures.push(...(await this.queueMapBatch({ name, entry, events })));
    }
    return failures;
  }

  /** One map handler's gated batch onto its queue; a failed send is answered, not thrown. */
  private async queueMapBatch({
    name,
    entry,
    events,
  }: {
    name: string;
    entry: SealedMapProjection<EventType>;
    events: readonly EventType[];
  }): Promise<FailedHandoff<EventType>[]> {
    const { definition: mapProj, open: openMap } = entry;
    const { accepted, declined } = await this.mapEventsToQueue({
      name,
      mapProj,
      openMap,
      events,
    });

    incrementEsMapProjectionEnqueueTotal({
      pipelineName: this.pipelineName,
      projectionName: name,
      outcome: "filtered",
      count: declined,
    });
    incrementEsMapProjectionEnqueueTotal({
      pipelineName: this.pipelineName,
      projectionName: name,
      outcome: "queued",
      count: accepted.length,
    });
    if (accepted.length === 0) return [];

    const queueProcessor = this.queueManager.getHandlerQueue(name);
    if (!queueProcessor) return [];
    try {
      await queueProcessor.sendBatch(accepted);
      return [];
    } catch (error) {
      this.logDispatchFailure({
        error,
        fields: {
          handlerName: name,
          tenantId: accepted[0]?.tenantId,
          eventCount: accepted.length,
        },
        message: "Failed to dispatch batch of events to map projection queue",
      });
      return [{ kind: "map", lane: name, events: accepted, error: toError(error) }];
    }
  }

  /** Inline sync processing, event by event across every map projection. */
  private async processMapsInline(
    events: readonly EventType[],
  ): Promise<FailedHandoff<EventType>[]> {
    const failures: FailedHandoff<EventType>[] = [];
    for (const event of events) {
      for (const [name, { definition: mapProj, open: openMap }] of this.mapProjections) {
        if (mapProj.options?.disabled) continue;
        failures.push(...(await this.inlineMapEvent({ name, mapProj, openMap, event })));
      }
    }
    return failures;
  }

  /**
   * The same gate the queued branch applies, so the inline path (tests,
   * queue-less runtimes) reaches the same set of mapped records: a seam that
   * answered differently in the two modes would make every inline test a lie.
   */
  private async inlineMapEvent({
    name,
    mapProj,
    openMap,
    event,
  }: {
    name: string;
    mapProj: SealedMapProjection<EventType>["definition"];
    openMap: OpenMapProjection<EventType>;
    event: EventType;
  }): Promise<FailedHandoff<EventType>[]> {
    if (mapProj.eventTypes.length > 0 && !mapProj.eventTypes.includes(event.type)) return [];

    const accepted = this.mapEnqueueAccepts({ openMap, name, event });
    incrementEsMapProjectionEnqueueTotal({
      pipelineName: this.pipelineName,
      projectionName: name,
      outcome: accepted ? "queued" : "filtered",
    });
    if (!accepted) return [];

    try {
      await this.executeInlineMapProjection({ name, openMap, event });
      return [];
    } catch (error) {
      handleError({
        error,
        category: categorizeError(error),
        logger: this.logger,
        context: {
          handlerName: name,
          eventType: event.type,
          aggregateId: String(event.aggregateId),
          tenantId: event.tenantId,
        },
      });
      return [{ kind: "map", lane: name, events: [event], error: toError(error) }];
    }
  }

  /**
   * The fold's enqueue-time gate, the map's twin: fail-OPEN on a throw, since
   * admitting costs one job whose apply() ignores the event, declining could drop a count.
   */
  private foldEnqueueAccepts({
    fold,
    name,
    event,
  }: {
    fold: FoldProjectionView<EventType>;
    name: string;
    event: EventType;
  }): boolean {
    const filter = fold.options?.enqueue?.filter;
    if (!filter) return true;
    try {
      return filter(event);
    } catch (error) {
      this.logger.warn(
        {
          projectionName: name,
          eventId: event.id,
          eventType: event.type,
          tenantId: String(event.tenantId),
          error,
        },
        "Fold projection enqueue filter threw; admitting the event so no count is lost",
      );
      return true;
    }
  }

  /**
   * The map projection's enqueue-time gate (ADR-069 invariant 4). Fail-OPEN
   * on a throw, unlike the subscriber seam — admitting costs one wasted job,
   * declining would drop a row.
   */
  private mapEnqueueAccepts({
    openMap,
    name,
    event,
  }: {
    openMap: OpenMapProjection<EventType>;
    name: string;
    event: EventType;
  }): boolean {
    try {
      return openMap((definition, consumes) => {
        const filter = definition.options?.enqueue?.filter;
        return !filter || !consumes(event) || filter(event);
      });
    } catch (error) {
      this.logger.warn(
        {
          projectionName: name,
          eventId: event.id,
          eventType: event.type,
          tenantId: String(event.tenantId),
          error,
        },
        "Map projection enqueue filter threw; admitting the event so no record is lost",
      );
      return true;
    }
  }

  private async dispatchToEventSubscribers(
    events: readonly EventType[],
  ): Promise<FailedHandoff<EventType>[]> {
    const queued = this.queueManager.hasSubscriberQueues();
    const failures: FailedHandoff<EventType>[] = [];

    for (const [name, subscriber] of this.eventSubscribers) {
      if (subscriber.options?.disabled) continue;
      const matching =
        subscriber.eventTypes.length === 0
          ? events
          : events.filter((event) => subscriber.eventTypes.includes(event.type));
      for (const event of matching) {
        try {
          await this.deliverToSubscriber({ name, subscriber, event, queued });
        } catch (error) {
          this.reportSubscriberFailure({ name, event, error });
          failures.push({ kind: "subscriber", lane: name, events: [event], error: toError(error) });
        }
      }
    }
    return failures;
  }

  private async deliverToSubscriber({
    name,
    subscriber,
    event,
    queued,
  }: {
    name: string;
    subscriber: EventSubscriberDefinition<EventType>;
    event: EventType;
    queued: boolean;
  }): Promise<void> {
    const enqueue = subscriber.options?.enqueue;
    // Enqueue-time filter (ADR-069 invariant 4): a throw is NOT caught
    // as `false` — it falls to the caller, which records the hand-off.
    if (enqueue?.filter && !enqueue.filter(event)) {
      incrementEsSubscriberEnqueueTotal({
        pipelineName: this.pipelineName,
        subscriberName: name,
        outcome: "filtered",
      });
      return;
    }

    // Claim-check staging (ADR-069): a throw here is counted `failed` and
    // the hand-off is recorded for re-drive from the event log.
    // Deploy-order matters: a worker on the previous build silently
    // completes a reference job it can't decode. See `EnqueueDispatchOptions.stage`.
    const staged = enqueue?.stage ? (enqueue.stage(event) as EventType) : event;

    const queue = queued ? this.queueManager.getSubscriberQueue(name) : undefined;
    if (queue) {
      await queue.send(staged);
    } else {
      await this.handleSubscriber(subscriber, staged);
    }

    // Counted only once the handoff succeeded, so a queue outage never
    // inflates `staged`/`referenced`. Split is by event-type identity:
    // a `stage` that rebuilds the same type still counts as "staged".
    incrementEsSubscriberEnqueueTotal({
      pipelineName: this.pipelineName,
      subscriberName: name,
      outcome: staged.type === event.type ? "staged" : "referenced",
    });
  }

  /**
   * A drained queue's refusal is a shutdown whose consumer drain overran its budget; the caller
   * keeps these events for re-drive, so it warns. Every other dispatch failure stays an error.
   * Spec: specs/background/queue-drain-send-gate.feature
   */
  private logDispatchFailure({
    error,
    fields,
    message,
  }: {
    error: unknown;
    fields: Record<string, unknown>;
    message: string;
  }): void {
    if (isQueueStagingClosed(error)) {
      this.logger.warn(
        {
          ...fields,
          error,
          reason: "the queue's drain finished during shutdown; kept for re-drive",
        },
        message,
      );
      return;
    }
    if (isTenantBacklogFull(error)) {
      this.logger.warn(
        { ...fields, error, reason: "the tenant's queue backlog is full; kept for re-drive" },
        message,
      );
      return;
    }
    this.logger.error({ ...fields, error }, message);
  }

  /**
   * Counts a failed staging. The caller records the hand-off for re-drive;
   * without this count a thrown filter/stage/send moved no series at all.
   */
  private reportSubscriberFailure({
    name,
    event,
    error,
  }: {
    name: string;
    event: EventType;
    error: unknown;
  }): void {
    incrementEsSubscriberEnqueueTotal({
      pipelineName: this.pipelineName,
      subscriberName: name,
      outcome: "failed",
    });
    this.logDispatchFailure({
      error,
      fields: {
        subscriberName: name,
        eventId: event.id,
        eventType: event.type,
        aggregateId: String(event.aggregateId),
        tenantId: event.tenantId,
      },
      message: "Event subscriber dispatch failed",
    });
  }

  private async handleSubscriber(
    subscriber: EventSubscriberDefinition<EventType>,
    event: EventType,
    delivery: { deliveryAttempt?: number } = {},
  ): Promise<void> {
    await this.runSubscriber({
      subscriber,
      spanName: "EventSubscriber.handle",
      attributes: {
        "event.id": event.id,
        "event.type": event.type,
        "event.aggregate_id": String(event.aggregateId),
        "tenant.id": String(event.tenantId),
      },
      fn: () =>
        subscriber.handle(event, {
          tenantId: String(event.tenantId),
          aggregateId: String(event.aggregateId),
          ...delivery,
        }),
    });
  }

  /** A coalesced batch (ADR-066), one `handleBatch` call; each event keeps its own context. */
  private async handleSubscriberBatch({
    subscriber,
    handleBatch,
    events,
    context,
  }: {
    subscriber: EventSubscriberDefinition<EventType>;
    handleBatch: NonNullable<EventSubscriberDefinition<EventType>["handleBatch"]>;
    events: EventType[];
    context: { tenantId: string; deliveryAttempt?: number };
  }): Promise<void> {
    await this.runSubscriber({
      subscriber,
      spanName: "EventSubscriber.handleBatch",
      attributes: { "batch.size": events.length, "tenant.id": String(context.tenantId) },
      fn: () =>
        handleBatch(
          events,
          events.map((event) => ({
            tenantId: String(event.tenantId),
            aggregateId: String(event.aggregateId),
            ...deliveryAttemptOf(context),
          })),
        ),
    });
  }

  /** Runs one subscriber call under its span, counting and timing it, warning when slow. */
  private async runSubscriber({
    subscriber,
    spanName,
    attributes,
    fn,
  }: {
    subscriber: EventSubscriberDefinition<EventType>;
    spanName: string;
    attributes: Record<string, string | number>;
    fn: () => Promise<void>;
  }): Promise<void> {
    await this.tracer.withActiveSpan(
      spanName,
      {
        kind: SpanKind.INTERNAL,
        attributes: {
          "subscriber.name": subscriber.name,
          "pipeline.name": this.pipelineName,
          ...attributes,
        },
      },
      async () => {
        await withMetrics({
          fn,
          onComplete: (ms) => {
            incrementEsSubscriberTotal({
              pipelineName: this.pipelineName,
              subscriberName: subscriber.name,
              status: "completed",
            });
            observeEsSubscriberDuration({
              pipelineName: this.pipelineName,
              subscriberName: subscriber.name,
              durationMs: ms,
            });
            if (ms >= SLOW_PROJECTION_OPERATION_MS) {
              this.logger.warn(
                {
                  pipelineName: this.pipelineName,
                  subscriberName: subscriber.name,
                  durationMs: Math.round(ms),
                },
                "Event subscriber execution is slow",
              );
            }
          },
          onFail: (ms) => {
            incrementEsSubscriberTotal({
              pipelineName: this.pipelineName,
              subscriberName: subscriber.name,
              status: "failed",
            });
            observeEsSubscriberDuration({
              pipelineName: this.pipelineName,
              subscriberName: subscriber.name,
              durationMs: ms,
            });
            if (ms >= SLOW_PROJECTION_OPERATION_MS) {
              this.logger.warn(
                {
                  pipelineName: this.pipelineName,
                  subscriberName: subscriber.name,
                  durationMs: Math.round(ms),
                },
                "Failed event subscriber execution was slow",
              );
            }
          },
        });
      },
    );
  }

  /** The job's events this lane still applies: none a running replay covers, none refused. */
  private async eventsToApply({
    projectionName,
    events,
  }: {
    projectionName: string;
    events: EventType[];
  }): Promise<EventType[]> {
    const live = await this.withoutReplaySkipped({ projectionName, events });
    const [first] = live;
    if (!first || !this.eventAdmission) return live;
    return [...(await this.eventAdmission({ tenantId: String(first.tenantId), events: live }))];
  }

  /** Checked together, so a batch's marker reads share round trips instead of queueing. */
  private async withoutReplaySkipped({
    projectionName,
    events,
  }: {
    projectionName: string;
    events: EventType[];
  }): Promise<EventType[]> {
    const checker = this.replayMarkerChecker;
    if (!checker) return events;
    const decisions = await Promise.all(
      events.map((event) => checker.check(projectionName, event)),
    );
    return events.filter((_, index) => decisions[index] !== "skip");
  }

  private async processStateProjectionEvents<State>({
    projectionName,
    projection,
    events,
    context,
  }: {
    projectionName: string;
    projection: StateProjectionDefinition<State, EventType>;
    events: EventType[];
    context: EventStoreReadContext<EventType>;
  }): Promise<void> {
    if (events.length === 0) return;
    const first = events[0]!;

    await this.tracer.withActiveSpan(
      events.length === 1
        ? "ProjectionRouter.processStateProjectionEvent"
        : "ProjectionRouter.processStateProjectionBatch",
      {
        kind: SpanKind.INTERNAL,
        attributes: {
          "projection.name": projectionName,
          "projection.kind": "state",
          "event.count": events.length,
          "event.id": first.id,
          "event.type": first.type,
          "event.aggregate_id": String(first.aggregateId),
          "tenant.id": String(first.tenantId),
        },
      },
      async () => {
        const readContext: EventStoreReadContext<EventType> = {
          tenantId: first.tenantId,
        };
        EventUtils.validateTenantId(readContext, "processStateProjectionEvents");

        const toApply = await this.eventsToApply({ projectionName, events });
        if (toApply.length === 0) return;

        const key = projection.key ? projection.key(toApply[0]!) : undefined;
        const storeContext = await this.buildStoreContext({
          projectionName,
          event: toApply[0]!,
          key,
          deliveryAttempt: context.deliveryAttempt,
        });
        await withMetrics({
          fn: () =>
            this.stateProjectionExecutor.execute({
              projection,
              events: toApply,
              context: storeContext,
            }),
          onComplete: (ms) => {
            incrementEsProjectionTotal({
              pipelineName: this.pipelineName,
              projectionKind: "state",
              projectionName,
              status: "completed",
            });
            observeEsProjectionDuration({
              pipelineName: this.pipelineName,
              projectionKind: "state",
              projectionName,
              durationMs: ms,
            });
            if (ms >= SLOW_PROJECTION_OPERATION_MS) {
              this.logger.warn(
                {
                  pipelineName: this.pipelineName,
                  projectionKind: "state",
                  projectionName,
                  eventCount: toApply.length,
                  durationMs: Math.round(ms),
                },
                "State projection execution is slow",
              );
            }
          },
          onFail: (ms) => {
            incrementEsProjectionTotal({
              pipelineName: this.pipelineName,
              projectionKind: "state",
              projectionName,
              status: "failed",
            });
            observeEsProjectionDuration({
              pipelineName: this.pipelineName,
              projectionKind: "state",
              projectionName,
              durationMs: ms,
            });
            if (ms >= SLOW_PROJECTION_OPERATION_MS) {
              this.logger.warn(
                {
                  pipelineName: this.pipelineName,
                  projectionKind: "state",
                  projectionName,
                  eventCount: toApply.length,
                  durationMs: Math.round(ms),
                },
                "Failed state projection execution was slow",
              );
            }
          },
        });
      },
    );
  }

  /**
   * Processes a single event for a fold projection (incremental).
   * The fold state in the store serves as the checkpoint — no separate checkpoint tracking needed.
   */
  private async processFoldProjectionEvent<State>({
    projectionName,
    fold,
    event,
    context,
  }: {
    projectionName: string;
    fold: FoldProjectionDefinition<State, EventType>;
    event: EventType;
    context: EventStoreReadContext<EventType>;
  }): Promise<void> {
    await this.tracer.withActiveSpan(
      "ProjectionRouter.processFoldProjectionEvent",
      {
        kind: SpanKind.INTERNAL,
        attributes: {
          "projection.name": projectionName,
          "event.id": event.id,
          "event.type": event.type,
          "event.aggregate_id": String(event.aggregateId),
        },
      },
      async () => {
        EventUtils.validateTenantId(context, "processFoldProjectionEvent");

        const toApply = await this.eventsToApply({ projectionName, events: [event] });
        if (toApply.length === 0) return;

        const key = fold.key ? fold.key(event) : undefined;
        const storeContext = await this.buildStoreContext({
          projectionName,
          event,
          key,
          deliveryAttempt: context.deliveryAttempt,
        });

        const foldState = await withMetrics({
          fn: () => this.foldExecutor.execute(fold, event, storeContext),
          onComplete: (ms) => {
            incrementEsFoldProjectionTotal({
              pipelineName: this.pipelineName,
              projectionName,
              status: "completed",
            });
            observeEsFoldProjectionDuration({
              pipelineName: this.pipelineName,
              projectionName,
              durationMs: ms,
            });
          },
          onFail: (ms) => {
            incrementEsFoldProjectionTotal({
              pipelineName: this.pipelineName,
              projectionName,
              status: "failed",
            });
            observeEsFoldProjectionDuration({
              pipelineName: this.pipelineName,
              projectionName,
              durationMs: ms,
            });
          },
        });

        // After fold succeeds, dispatch to subscribers for this fold. The fold
        // state is durable by this point, so a throw from here redelivers
        // events the store already contains.
        await this.dispatchSubscribersAfterStore({
          projectionName,
          events: [event],
          foldState,
        });
      },
    );
  }

  /**
   * A throw here fails the job without un-writing the state, so the queue
   * redelivers events the store already holds — see {@link recordPostStoreFailure}.
   * Shared by the single-event and batch paths.
   */
  private async dispatchSubscribersAfterStore({
    projectionName,
    events,
    foldState,
  }: {
    projectionName: string;
    events: EventType[];
    foldState: unknown;
  }): Promise<void> {
    const subscribers = this.subscribersForFold.get(projectionName);
    if (!subscribers || subscribers.length === 0) return;

    try {
      await this.dispatchToSubscribers({
        projectionName,
        subscribers,
        deliveries: events.map((event) => ({ event, foldState })),
      });
    } catch (error) {
      this.recordPostStoreFailure({
        projectionName,
        stage: "subscriber_dispatch",
        events,
        error,
      });
      throw error;
    }
  }

  /**
   * Distinct from a plain fold failure: the store already holds this batch,
   * so the retry re-applies it — accumulating folds double-count as a result.
   * Warn-logged with aggregate/event ids for post-incident reconciliation.
   */
  private recordPostStoreFailure({
    projectionName,
    stage,
    events,
    error,
  }: {
    projectionName: string;
    stage: "subscriber_dispatch";
    events: EventType[];
    error: unknown;
  }): void {
    incrementEsFoldPostStoreFailure({ projectionName, stage });
    const first = events[0];
    this.logger.warn(
      {
        projection: projectionName,
        stage,
        tenantId: first ? String(first.tenantId) : undefined,
        aggregateId: first ? String(first.aggregateId) : undefined,
        eventCount: events.length,
        eventIds: events.slice(0, MAX_LOGGED_EVENT_IDS).map((e) => e.id),
        error,
      },
      "Fold failed after its state was stored — the retry will re-apply events the store already holds",
    );
  }

  /**
   * A single load/apply/store cycle for same-aggregate events (see
   * `FoldProjectionExecutor.executeBatch`), used by the GroupQueue's coalescing
   * path. Subscribers fire once with the final folded state.
   */
  private async processFoldProjectionBatch<State>({
    projectionName,
    fold,
    events,
    context,
  }: {
    projectionName: string;
    fold: FoldProjectionDefinition<State, EventType>;
    events: EventType[];
    context: EventStoreReadContext<EventType>;
  }): Promise<void> {
    if (events.length === 0) return;

    await this.tracer.withActiveSpan(
      "ProjectionRouter.processFoldProjectionBatch",
      {
        kind: SpanKind.INTERNAL,
        attributes: {
          "projection.name": projectionName,
          "event.count": events.length,
          "event.aggregate_id": String(events[0]!.aggregateId),
        },
      },
      async () => {
        EventUtils.validateTenantId(context, "processFoldProjectionBatch");

        let toApply = await this.eventsToApply({ projectionName, events });
        if (toApply.length === 0) return;

        // Apply (and dispatch subscribers) in occurredAt order — the same order
        // executeBatch folds in — so subscriber metadata and the final state are
        // consistent regardless of the order events were drained/dispatched in.
        toApply = [...toApply].toSorted(
          (a, b) =>
            (((a as Record<string, unknown>).occurredAt as number) ?? 0) -
            (((b as Record<string, unknown>).occurredAt as number) ?? 0),
        );

        const first = toApply[0]!;
        const key = fold.key ? fold.key(first) : undefined;
        const storeContext = await this.buildStoreContext({
          projectionName,
          event: first,
          key,
          deliveryAttempt: context.deliveryAttempt,
          isDeliveryContinuation: context.isDeliveryContinuation,
        });

        const foldState = await withMetrics({
          fn: () => this.foldExecutor.executeBatch(fold, toApply, storeContext),
          onComplete: (ms) => {
            incrementEsFoldProjectionTotal({
              pipelineName: this.pipelineName,
              projectionName,
              status: "completed",
            });
            observeEsFoldProjectionDuration({
              pipelineName: this.pipelineName,
              projectionName,
              durationMs: ms,
            });
          },
          onFail: (ms) => {
            incrementEsFoldProjectionTotal({
              pipelineName: this.pipelineName,
              projectionName,
              status: "failed",
            });
            observeEsFoldProjectionDuration({
              pipelineName: this.pipelineName,
              projectionName,
              durationMs: ms,
            });
          },
        });

        // See ProjectionRouter.collapseByJobId for why aggregate-keyed
        // subscribers collapse here. A post-store failure re-applies the
        // whole batch, so one failure can double-count up to
        // DEFAULT_FOLD_COALESCE_MAX_BATCH events against one aggregate.
        await this.dispatchSubscribersAfterStore({
          projectionName,
          events: toApply,
          foldState,
        });
      },
    );
  }

  /**
   * Builds the context a subscriber receives. Used for both shouldDispatch and
   * handle so the predicate can never see a different shape than the handler.
   */
  private buildSubscriberDispatchContext({
    event,
    foldState,
  }: {
    event: EventType;
    foldState: unknown;
  }) {
    return {
      tenantId: event.tenantId,
      aggregateId: String(event.aggregateId),
      foldState,
      isReplay: LIVE_DISPATCH_IS_REPLAY,
    };
  }

  /**
   * Evaluates a subscriber's optional shouldDispatch predicate. Fails open: a
   * thrown predicate is logged and treated as true so a predicate bug can
   * never drop a side effect (worst case is one redundant job).
   */
  private subscriberShouldDispatch(
    subscriber: SubscriberDispatchDefinition<EventType>,
    event: EventType,
    foldState: unknown,
  ): boolean {
    if (!subscriber.shouldDispatch) return true;

    try {
      return subscriber.shouldDispatch(
        event,
        this.buildSubscriberDispatchContext({ event, foldState }),
      );
    } catch (error) {
      this.logger.error(
        {
          subscriberName: subscriber.name,
          eventId: event.id,
          eventType: event.type,
          tenantId: event.tenantId,
          error,
        },
        "Subscriber shouldDispatch predicate threw — failing open and dispatching",
      );
      return true;
    }
  }

  /**
   * Pre-collapses to what the queue's dedup-by-`makeJobId` would leave behind
   * anyway, sparing an aggregate-keyed subscriber N redundant round-trips.
   */
  private collapseByJobId({
    subscriber,
    deliveries,
  }: {
    subscriber: SubscriberDispatchDefinition<EventType>;
    deliveries: SubscriberDelivery<EventType>[];
  }): SubscriberDelivery<EventType>[] {
    const makeJobId = subscriber.options?.makeJobId;
    if (!makeJobId || deliveries.length < 2) return deliveries;

    try {
      // Keep the LAST delivery per job id (matches the queue's dedup squash),
      // then re-sort survivors by original index so dispatch stays in
      // occurredAt order — a bare Map would order by each key's FIRST occurrence.
      const lastIndexPerJobId = new Map<string, number>();
      deliveries.forEach((delivery, index) => {
        lastIndexPerJobId.set(makeJobId(delivery), index);
      });
      const survivors = [...lastIndexPerJobId.values()].toSorted((a, b) => a - b);
      if (survivors.length === deliveries.length) return deliveries;

      incrementEsProjectionSubscriberCollapsedTotal(
        this.pipelineName,
        subscriber.name,
        deliveries.length - survivors.length,
      );
      return survivors.map((index) => deliveries[index]!);
    } catch (error) {
      // Fail open, like `shouldDispatch`: a throwing job-id function must never
      // drop a side effect. Worst case is the un-collapsed fan-out we had before.
      this.logger.error(
        {
          subscriberName: subscriber.name,
          eventCount: deliveries.length,
          error,
        },
        "Subscriber makeJobId threw while collapsing a batch — dispatching every event",
      );
      return deliveries;
    }
  }

  /**
   * Dispatches a coalesced batch to a fold's subscribers. Filters by
   * `shouldDispatch` BEFORE collapsing, so an aggregate-keyed subscriber gets
   * the last event it cared about, not the last event in the batch.
   */
  private relevantDeliveries({
    subscriber,
    deliveries,
  }: {
    subscriber: SubscriberDispatchDefinition<EventType>;
    deliveries: SubscriberDelivery<EventType>[];
  }): SubscriberDelivery<EventType>[] {
    const relevant: SubscriberDelivery<EventType>[] = [];
    for (const delivery of deliveries) {
      if (this.subscriberShouldDispatch(subscriber, delivery.event, delivery.foldState)) {
        relevant.push(delivery);
      } else {
        incrementEsProjectionSubscriberTotal(this.pipelineName, subscriber.name, "skipped");
      }
    }
    return relevant;
  }

  private async dispatchToSubscribers({
    projectionName,
    subscribers,
    deliveries,
  }: {
    projectionName: string;
    subscribers: SubscriberDispatchDefinition<EventType>[];
    deliveries: SubscriberDelivery<EventType>[];
  }): Promise<void> {
    const errors: Error[] = [];

    for (const subscriber of subscribers) {
      if (subscriber.options?.disabled) continue;
      if (this.isSubscriberExcluded(subscriber)) continue;

      const relevant = this.relevantDeliveries({ subscriber, deliveries });
      if (relevant.length === 0) continue;

      for (const { event, foldState } of this.collapseByJobId({
        subscriber,
        deliveries: relevant,
      })) {
        await this.dispatchOneToSubscriber({
          projectionName,
          subscriber,
          event,
          foldState,
          errors,
        });
      }
    }

    if (errors.length > 0) {
      throw new AggregateError(errors, `${errors.length} subscriber(s) failed during dispatch`);
    }
  }

  /**
   * Sends one event to one subscriber, collecting rather than throwing failures so
   * a single bad subscriber can't skip the ones after it.
   */
  private async dispatchOneToSubscriber({
    projectionName,
    subscriber,
    event,
    foldState,
    errors,
  }: {
    projectionName: string;
    subscriber: SubscriberDispatchDefinition<EventType>;
    event: EventType;
    foldState: unknown;
    errors: Error[];
  }): Promise<void> {
    const hasSubscriberQueues = this.queueManager.hasProjectionSubscriberQueues();

    if (hasSubscriberQueues) {
      const queueProcessor = this.queueManager.getProjectionSubscriberQueue(subscriber.name);
      if (queueProcessor) {
        try {
          await queueProcessor.send({ event, foldState });
        } catch (error) {
          this.logDispatchFailure({
            error,
            fields: {
              subscriberName: subscriber.name,
              projectionName,
              tenantId: event.tenantId,
              eventId: event.id,
            },
            message: "Failed to dispatch event to subscriber queue",
          });
          errors.push(toError(error));
        }
      } else {
        // Queue expected but not found — fall back to inline execution
        this.logger.warn(
          {
            subscriberName: subscriber.name,
            projectionName,
            eventId: event.id,
          },
          "Subscriber queue not found, falling back to inline execution",
        );
        await this.runSubscriberInline({
          projectionName,
          subscriber,
          event,
          foldState,
          errors,
          failureMessage: "Subscriber failed during inline fallback execution",
        });
      }
    } else {
      // Inline mode: call subscriber directly
      await this.runSubscriberInline({
        projectionName,
        subscriber,
        event,
        foldState,
        errors,
        failureMessage:
          "Subscriber failed during inline execution — fold state persisted in CH but subscriber side-effect (e.g. ES sync) was lost",
      });
    }
  }

  private async runSubscriberInline({
    projectionName,
    subscriber,
    event,
    foldState,
    errors,
    failureMessage,
  }: {
    projectionName: string;
    subscriber: SubscriberDispatchDefinition<EventType>;
    event: EventType;
    foldState: unknown;
    errors: Error[];
    failureMessage: string;
  }): Promise<void> {
    try {
      await withMetrics({
        fn: () =>
          subscriber.handle(event, this.buildSubscriberDispatchContext({ event, foldState })),
        onComplete: (ms) => {
          incrementEsProjectionSubscriberTotal(this.pipelineName, subscriber.name, "completed");
          observeEsProjectionSubscriberDuration(this.pipelineName, subscriber.name, ms);
        },
        onFail: (ms) => {
          incrementEsProjectionSubscriberTotal(this.pipelineName, subscriber.name, "failed");
          observeEsProjectionSubscriberDuration(this.pipelineName, subscriber.name, ms);
        },
      });
    } catch (error) {
      this.logger.error(
        {
          subscriberName: subscriber.name,
          projectionName,
          eventId: event.id,
          eventType: event.type,
          aggregateId: String(event.aggregateId),
          tenantId: event.tenantId,
          error,
        },
        failureMessage,
      );
      errors.push(toError(error));
    }
  }

  /**
   * Gets a fold projection by name for a given aggregate.
   */
  async getProjectionByName<ProjectionName extends keyof ProjectionTypes & string>({
    projectionName,
    aggregateId,
    context,
    options,
  }: {
    projectionName: ProjectionName;
    aggregateId: string;
    context: EventStoreReadContext<EventType>;
    options?: { key?: string };
  }): Promise<ProjectionTypes[ProjectionName] | null> {
    EventUtils.validateTenantId(context, "getProjectionByName");

    const fold = this.foldProjections.get(projectionName);
    if (!fold) {
      const availableNames = Array.from(this.foldProjections.keys()).join(", ");
      throw new ConfigurationError(
        "ProjectionRouter",
        `Fold projection "${projectionName}" not found. Available: ${availableNames || "none"}`,
        { projectionName },
      );
    }

    const lookupKey = options?.key ?? aggregateId;
    const storeContext: ProjectionStoreContext = {
      aggregateId,
      tenantId: context.tenantId,
    };

    const read = await fold.open<Promise<FoldStateRead<unknown>>>((definition) =>
      definition.store.get(lookupKey, storeContext),
    );
    if (read.kind === "empty") return null;

    return {
      id: `${projectionName}:${context.tenantId}:${aggregateId}`,
      aggregateId,
      tenantId: context.tenantId,
      version: fold.definition.version,
      data: read.state,
    } as ProjectionTypes[ProjectionName];
  }

  /**
   * Checks if a fold projection exists for a given aggregate.
   */
  async hasProjectionByName<ProjectionName extends keyof ProjectionTypes & string>({
    projectionName,
    aggregateId,
    context,
    options,
  }: {
    projectionName: ProjectionName;
    aggregateId: string;
    context: EventStoreReadContext<EventType>;
    options?: { key?: string };
  }): Promise<boolean> {
    const projection = await this.getProjectionByName({
      projectionName,
      aggregateId,
      context,
      options,
    });
    return projection !== null;
  }

  /**
   * Gets the list of registered fold projection names.
   */
  getProjectionNames(): string[] {
    return Array.from(this.foldProjections.keys());
  }

  /** What a history command folds whole; a keyed fold or a state row may hold more than it. */
  historyProjections(): {
    folds: SealedFoldProjection<EventType>[];
    maps: SealedMapProjection<EventType>[];
  } {
    const keyed = [...this.foldProjections.values()].find(({ definition }) => definition.key);
    if (keyed || this.hasStateProjections) {
      throw new ConfigurationError(
        "ProjectionRouter",
        `Pipeline "${this.pipelineName}" keeps rows that span aggregates, so no command may fold its aggregates whole`,
        { projectionName: keyed?.definition.name },
      );
    }
    return { folds: [...this.foldProjections.values()], maps: [...this.mapProjections.values()] };
  }

  get hasFoldProjections(): boolean {
    return this.foldProjections.size > 0;
  }

  get hasStateProjections(): boolean {
    return this.stateProjections.size > 0;
  }

  get hasMapProjections(): boolean {
    return this.mapProjections.size > 0;
  }

  get hasEventSubscribers(): boolean {
    return this.eventSubscribers.size > 0;
  }

  /** Returns true if the subscriber excludes the current execution target. */
  private isSubscriberExcluded(subscriber: SubscriberDispatchDefinition<EventType>): boolean {
    return !executionTargetMatches(subscriber.options?.runIn, this.executionTarget);
  }

  private async resolveRetention({
    projectionName,
    tenantId,
  }: {
    projectionName: string;
    tenantId: unknown;
  }): Promise<RetentionPolicy | null> {
    const resolver =
      this.laneRetentionPolicyResolvers.get(projectionName) ?? this.retentionPolicyResolver;
    if (!resolver) return null;
    return resolver.resolve(String(tenantId));
  }

  /** Shared per-event context so every projection executor sees the same shape. */
  private async buildStoreContext({
    projectionName,
    event,
    key,
    deliveryAttempt,
    isDeliveryContinuation,
  }: {
    projectionName: string;
    event: EventType;
    key?: string;
    deliveryAttempt?: number;
    isDeliveryContinuation?: boolean;
  }): Promise<ProjectionStoreContext> {
    const retentionPolicy = await this.resolveRetention({
      projectionName,
      tenantId: event.tenantId,
    });
    return {
      aggregateId: String(event.aggregateId),
      tenantId: event.tenantId,
      ...(key !== undefined ? { key } : {}),
      ...(deliveryAttempt !== undefined ? { deliveryAttempt } : {}),
      ...(isDeliveryContinuation !== undefined ? { isDeliveryContinuation } : {}),
      retentionPolicy,
    };
  }
}

/** Maps one pipeline event through a sealed map projection; null unless it consumes the event. */
function executeOwnMapEvent<E extends Event>({
  executor,
  openMap,
  event,
  context,
}: {
  executor: MapProjectionExecutor;
  openMap: OpenMapProjection<E>;
  event: E;
  context: ProjectionStoreContext;
}): Promise<unknown> {
  return openMap(async (definition, consumes) =>
    consumes(event) ? executor.execute(definition, event, context) : null,
  );
}

/** Maps the events of a batch that a sealed map projection consumes, each with its own context. */
function executeOwnMapBatch<E extends Event>({
  executor,
  openMap,
  events,
  contextFor,
}: {
  executor: MapProjectionExecutor;
  openMap: OpenMapProjection<E>;
  events: readonly E[];
  contextFor: (event: E) => ProjectionStoreContext;
}): Promise<{ event: E; record: unknown }[]> {
  return openMap((definition, consumes) => {
    const owned = events.filter(consumes);
    return executor.executeBatch(definition, owned, owned.map(contextFor));
  });
}

/** A sealed map projection's group key, answering undefined for an event it does not consume. */
function ownMapGroupKey<E extends Event>(
  openMap: OpenMapProjection<E>,
): ((event: E) => string | undefined) | undefined {
  return openMap((definition, consumes) => {
    const key = definition.options?.groupKeyFn;
    return key && ((event: E) => (consumes(event) ? key(event) : undefined));
  });
}
