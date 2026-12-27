import type { ExhaustedOutcome } from "@langwatch/group-queue";

import type { Event } from "../domain/types.ts";
import type { LimitedSlots } from "../queues/queue.types.ts";
import type { EventLogPageCursor } from "../stores/event-log-page-order.ts";
import type { EventLogProbe } from "../stores/repositories/eventRepository.types.ts";
import type { EnqueueDispatchOptions } from "../subscribers/eventSubscriber.types.ts";
import type {
  ErasedStateContext,
  FoldCacheRead,
  ProjectionStoreContext,
} from "./projectionStoreContext.ts";

// Stateful projection folding events into accumulated state via pure functions:
// `init()` for initial state, `apply()` for state + event → new state.
export interface FoldProjectionDefinition<State, E extends Event = Event> {
  /** Unique name for this projection within the pipeline. */
  name: string;

  /** Schema version (YYYY-MM-DD calendar date) for this projection's stored data. */
  version: string;

  /** Event types this projection reacts to. Used by the router to dispatch. */
  eventTypes: readonly string[];

  /** Returns the initial empty state before any events are applied. */
  init(): State;

  /**
   * Pure function: produces new state from previous state and an event.
   * Must be side-effect free — all I/O happens in the store.
   */
  apply: (state: State, event: E) => State;

  /** Store for persisting and retrieving the fold state. */
  store: FoldProjectionStore<State>;

  /**
   * Custom key extractor. Defaults to aggregateId.
   * Useful for cross-cutting projections that group by something other than aggregateId
   * (e.g., tenantId:date for daily counts).
   */
  key?: (event: E) => string;

  /** Optional processing behavior configuration. */
  options?: FoldProjectionOptions<E>;

  /**
   * Key name for the LastEventOccurredAt field on the state.
   * Used by the executor to detect out-of-order events.
   */
  LastEventOccurredAtKey: string;

  /**
   * Loads all events for an aggregate, sorted by occurredAt ASC, to re-fold
   * from scratch on out-of-order events. Auto-wired by EventSourcingService;
   * optional at the type level only because it's set after construction.
   */
  eventLoader?: (context: {
    tenantId: string;
    aggregateId: string;
    /** occurredAt (ms) of the event that triggered the re-fold, used to
     * lower-bound the event_log rehydration scan for time-local aggregates. */
    occurredAtMs?: number;
    /** Leaves out what a delete the server has not finished yet names, as after an erasure. */
    shouldApplyDeletes?: boolean;
  }) => Promise<Event[]>;

  // Loads aggregate's events up to and including upToEvent; bounding prevents
  // re-folds from pre-applying persisted but still-queued events.
  eventLoaderUpTo?: (context: {
    tenantId: string;
    aggregateId: string;
    upToEvent: Event;
  }) => Promise<Event[]>;

  // Paginated variant of eventLoaderUpTo for streaming store-miss re-folds of
  // huge aggregates; auto-wired when event store supports paginated reads. Pages come in
  // key order, not time order, so only an order-insensitive fold may use it.
  eventLoaderUpToPaged?: (context: {
    tenantId: string;
    aggregateId: string;
    upToEvent: Event;
    after: EventLogPageCursor | undefined;
    limit: number;
  }) => Promise<Event[]>;

  // Whether the log holds `event` and anything accepted before it, for a store miss under
  // refoldOnStoreMiss to tell a new aggregate from a saved state not visible yet. Auto-wired.
  eventLogProbe?: (context: {
    tenantId: string;
    aggregateId: string;
    event: Event;
    ignoreEventIds?: readonly string[];
  }) => Promise<EventLogProbe>;
}

/**
 * Fold enqueue-time filter seam, mirroring the map's: filter must never reject what apply()
 * would change (superset safe, subset is silent data loss). Derive both from one declaration.
 */
export type FoldEnqueueDispatchOptions<E extends Event = Event> = Pick<
  EnqueueDispatchOptions<E>,
  "filter"
>;

/**
 * Options for configuring fold projection processing behavior. Generic in the
 * projection's own event type for typed filters.
 */
export interface FoldProjectionOptions<E extends Event = Event, State = unknown> {
  /** Disable this projection in the assembled runtime. */
  disabled?: boolean;
  // `occurredAt` (default) follows business time; `acceptedAt` follows
  // event-log cursor for lifecycle aggregates where accepted order must win.
  eventOrdering?: "occurredAt" | "acceptedAt";
  // Max same-aggregate events to coalesce per cycle (default 500); set 1
  // to opt out; converts O(n²) backlog into O(n).
  coalesceMaxBatch?: number;
  // Bound store read-back to a time window around folded event's business
  // time; unwindowed retry is the correctness net. Omit for non-partitioned reads.
  // `fallbackLookbackStepsMs`: on a miss, re-read reaching each step back from the event,
  // narrowest first, instead of one unbounded read; a miss at the widest is final.
  readWindow?: {
    widthMs: number;
    fallbackLookbackStepsMs?: readonly number[];
    /** A business time the window must also cover when occurredAt is an arrival time. */
    anchorOf?: (event: Event) => number | undefined;
  };
  // Re-fold from event log on store miss; transitional only for rows predating
  // read-back columns. See ADR-066; requires eventLoaderUpTo and RedisCachedFoldStore.
  refoldOnStoreMiss?: boolean;
  // Treat ABSENT store read as authoritative (fold from init without fallback);
  // requires store never declines write and readWindow covers every live row.
  trustAbsentMiss?: boolean;
  // Re-fold aggregate history for out-of-order events; set false when apply
  // is order-insensitive (sum, counter) and commutes on event data not arrival order.
  refoldOnOutOfOrder?: boolean;
  // Every copy sent under one idempotency key is folded, not only the first: a batch and a rebuild
  // in the order the log accepted them, live jobs as they arrive. Needs `eventOrdering:
  // "acceptedAt"` and an apply that tells an older copy arriving late and changes nothing for a
  // repeated one. The log merges one week's copies into the last accepted, never across weeks.
  lastCopyWins?: boolean;
  /**
   * What a rebuild starts from beside init(): the fields that say where the stored row stands. It
   * reads the log in another order than events arrived, and a row filed elsewhere is a second one.
   */
  keptOnRebuild?(stored: State): Partial<State>;
  // Keyed folds can't rebuild from one aggregate, so a missed hand-off retires dead.
  // True re-sends the single event onto the live lane instead: only safe when applying
  // an event twice changes nothing. Ignored for unkeyed folds, which always rebuild.
  resendOnRedelivery?: boolean;
  // A spent fold job blocks its group (default) or is dead-lettered; order-tolerant folds only.
  onExhausted?: ExhaustedOutcome;
  /** `"first"` for a fold of what slow limited work produced; see {@link LimitedSlots}. */
  limitedSlots?: LimitedSlots;
  /**
   * Enqueue-time gate: an event this fold would leave unchanged never mints a job.
   * Evaluated at fan-out after the event-type match; a replay or re-fold still hands
   * apply() every event, so apply() must ignore what the filter declines.
   */
  enqueue?: FoldEnqueueDispatchOptions<E>;
}

// ADR-146: `empty` until the first event is folded.
export type FoldStateRead<State> = { kind: "folded"; state: State } | { kind: "empty" };

/**
 * Store interface for fold projections.
 * Handles persistence and retrieval of fold state.
 */
export interface FoldProjectionStore<State> {
  /**
   * Persists the current fold state for an aggregate. A store that stamps columns of its own
   * onto the state answers the state as persisted, so a cache in front holds what a read-back
   * would decode; answering nothing means the state handed in was persisted as is.
   */
  store: (state: State, context: ProjectionStoreContext) => Promise<State | void>;

  /**
   * What a replay writes instead of this store: a store behind a cache answers its durable tier,
   * and a store wrapping one answers that tier wrapped. Absent, a replay writes this store.
   */
  replayTier?: () => FoldProjectionStore<State>;

  /** Drops the cached states and keeps the durable rows; a store that caches nothing has none. */
  evict?: (contexts: readonly ProjectionStoreContext[]) => Promise<void>;

  /** Optional batch store for persisting multiple fold states at once. */
  storeBatch?: (entries: { state: State; context: ProjectionStoreContext }[]) => Promise<void>;

  /** The folded state for an aggregate, or `empty` when nothing has been folded yet. */
  get: (aggregateId: string, context: ProjectionStoreContext) => Promise<FoldStateRead<State>>;

  /**
   * Deletes an aggregate's folded state before a rebuild stores it again (ADR-217 §12), once per
   * `erasureId`: a state stored after that delete stays. Deleting no row is not an error.
   * Optional: a store without it refuses a rebuild that finds no events left.
   */
  delete?: (aggregateId: string, context: ErasedStateContext) => Promise<void>;

  // Retrieves state with ids of already-folded events for redelivery dedup.
  // Executor prefers this over get() so dedup survives cache loss.
  getWithApplied?: (
    aggregateId: string,
    context: ProjectionStoreContext,
  ) => Promise<{
    state: State | null;
    appliedEventIds: string[];
    // Why state is null: `absent` = no row, `undecodable` = row refused (version
    // gate). Distinction is load-bearing; executor re-reads unwindowed for absent only.
    miss?: "absent" | "undecodable";
    /** What the cache in front of the durable store answered, when it may hold an entry. */
    cacheRead?: FoldCacheRead;
  }>;
}
