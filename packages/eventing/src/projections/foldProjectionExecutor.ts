import { createLogger } from "@langwatch/observability";

import type { Event } from "../domain/types.ts";
import {
  incrementEsFoldAbsentMissTrustedTotal,
  incrementEsFoldDuplicateEventsSkipped,
  incrementEsFoldReadWindowFallbackTotal,
  incrementEsFoldRefoldOnMissTotal,
  incrementEsFoldRefoldTotal,
  incrementEsFoldStoreMissProbeTotal,
  incrementEsProjectionRebuildTotal,
  observeEsFoldBlindReapplyEvents,
} from "../metrics.ts";
import { ConfigurationError, FoldStateNotVisibleError } from "../services/errorHandling.ts";
import {
  type EventLogPageCursor,
  eventLogPageCursorAfter,
} from "../stores/event-log-page-order.ts";
import { eventEraseScope, isErasedBy } from "../stores/eventEraseScope.ts";
import { compareOrdinal } from "../utils/compareOrdinal.ts";
import { LoopTurns } from "../utils/loopTurns.ts";
import type { AggregateSpan } from "./aggregateRefold.ts";
import {
  type AppliedArrival,
  appliedTokenOf,
  newestApplied,
  withAppliedArrival,
} from "./appliedToken.ts";
import { mergeAppliedEventIds } from "./foldCache/foldCacheEntry.ts";
import type { FoldProjectionDefinition } from "./foldProjection.types.ts";
import {
  type ErasedStateContext,
  type FoldCacheRead,
  type ProjectionStoreContext,
  readWindowAround,
} from "./projectionStoreContext.ts";
import { projectionConsumes } from "./sealedProjection.ts";

const logger = createLogger("langwatch:event-sourcing:fold-executor");

/**
 * Event ids carried in a blind-reapply log line. A coalesced batch can hold up
 * to COALESCE_MAX_BATCH events; the ids are for identifying which aggregates to
 * reconcile afterwards, and a handful is enough to find the trace.
 */
const MAX_LOGGED_EVENT_IDS = 10;

/**
 * Projections that already warned about a read-window recovery this process.
 * Bounded by the number of registered projections; see the warn site.
 */
const readWindowRecoveryWarned = new Set<string>();

/**
 * What a re-fold history read still misses before it may replace the loaded
 * state. See `FoldProjectionExecutor.historyReadGap`.
 */
type HistoryReadGap = {
  missingAppliedIds: string[];
  isFrontierMissing: boolean;
};

/**
 * Arrival time, then the id: the order of two events the event log accepted,
 * and the tie-break for two that carry the same business time. The id is what
 * keeps two replays of one history from disagreeing.
 */
function compareArrival(a: Event, b: Event): number {
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  return compareOrdinal(a.id, b.id);
}

function compareFoldEvents<State, E extends Event>(
  projection: FoldProjectionDefinition<State, E>,
  a: E,
  b: E,
): number {
  if (projection.options?.eventOrdering === "acceptedAt") {
    return compareArrival(a, b);
  }

  // Business time first, then arrival. Two events can share one `occurredAt`:
  // a fold that re-reads its history merges the delivered events back in, and
  // a tie there would keep whatever order the merge produced rather than the
  // order the events arrived in, so a last-write-wins fold could commit the
  // earlier one.
  if (a.occurredAt !== b.occurredAt) return a.occurredAt - b.occurredAt;
  return compareArrival(a, b);
}

/**
 * Warns once per projection and process, then logs at debug: a width that is always wrong would
 * warn per event, and the fallback metric's `recovered` count is the ongoing signal.
 */
function warnOfReadOutsideWindow({
  projectionName,
  context,
}: {
  projectionName: string;
  context: ProjectionStoreContext;
}): void {
  const level = readWindowRecoveryWarned.has(projectionName) ? "debug" : "warn";
  readWindowRecoveryWarned.add(projectionName);
  logger[level](
    {
      projection: projectionName,
      tenantId: String(context.tenantId),
      aggregateId: context.aggregateId,
      readWindow: context.readWindow,
    },
    "Fold state found outside the declared read window — the window missed a live aggregate; widen readWindow.widthMs if this recurs",
  );
}

/** The context a state is stored with, naming what the fold cache answered when it was loaded. */
function withFoldCacheRead(
  context: ProjectionStoreContext,
  foldCacheRead: FoldCacheRead | undefined,
): ProjectionStoreContext {
  return foldCacheRead === undefined ? context : { ...context, foldCacheRead };
}

/**
 * Whether a re-fold may read history in key-ordered pages: only an order-insensitive fold that
 * does not follow accepted order, since a page puts a later event before an earlier one.
 */
function readsKeyOrderedPages<State, E extends Event>(
  projection: FoldProjectionDefinition<State, E>,
): boolean {
  return (
    projection.eventLoaderUpToPaged !== undefined &&
    projection.options?.refoldOnOutOfOrder === false &&
    projection.options?.eventOrdering !== "acceptedAt"
  );
}

/**
 * Whether an out-of-order event should replay history rather than apply on top of
 * loaded state. See `FoldProjectionOptions.refoldOnOutOfOrder` for the opt-out;
 * accepted-order folds never enter this path.
 */
function canRefold<State, E extends Event>(
  projection: FoldProjectionDefinition<State, E>,
  context: ProjectionStoreContext,
): boolean {
  if (projection.options?.refoldOnOutOfOrder === false) {
    incrementEsFoldRefoldTotal(projection.name, "declined");
    return false;
  }
  if (!projection.eventLoader) {
    incrementEsFoldRefoldTotal(projection.name, "unavailable");
    logger.warn(
      { projection: projection.name, aggregateId: context.aggregateId },
      "Out-of-order event detected but no eventLoader available — cannot re-fold",
    );
    return false;
  }
  incrementEsFoldRefoldTotal(projection.name, "performed");
  incrementEsProjectionRebuildTotal({
    projectionKind: "fold",
    projectionName: projection.name,
    reason: "out_of_order",
  });
  return true;
}

/**
 * Names the event the read is for and carries its occurredAt and, when the fold declares
 * `options.readWindow`, the `occurredAt ± widthMs` bound, stretched to also cover the fold's
 * `anchorOf` business time ± widthMs. Only the event id is added when occurredAt is unusable.
 */
function withReadHints<State, E extends Event>({
  context,
  event,
  projection,
}: {
  context: ProjectionStoreContext;
  event: Event;
  projection: FoldProjectionDefinition<State, E>;
}): ProjectionStoreContext {
  const named = { ...context, eventId: event.id };
  const occurredAt = (event as Record<string, unknown>).occurredAt;
  if (typeof occurredAt !== "number" || occurredAt <= 0) return named;
  const readWindow = projection.options?.readWindow;
  if (readWindow === undefined) return { ...named, occurredAtMs: occurredAt };
  const around = readWindowAround({ anchorMs: occurredAt, widthMs: readWindow.widthMs });
  const anchorMs = readWindow.anchorOf?.(event);
  if (typeof anchorMs !== "number" || anchorMs <= 0) {
    return { ...named, occurredAtMs: occurredAt, readWindow: around };
  }
  return {
    ...named,
    occurredAtMs: occurredAt,
    readWindow: {
      fromMs: Math.min(around.fromMs, anchorMs - readWindow.widthMs),
      toMs: Math.max(around.toMs, anchorMs + readWindow.widthMs),
    },
  };
}

/** The same read, with its window wide enough for a row filed anywhere in the aggregate's span. */
function withSpan({
  context,
  widthMs,
  span,
}: {
  context: ProjectionStoreContext;
  widthMs: number;
  span: AggregateSpan | undefined;
}): ProjectionStoreContext {
  const { readWindow } = context;
  if (!span || !readWindow) return context;
  return {
    ...context,
    readWindow: {
      fromMs: Math.min(readWindow.fromMs, span.firstAtMs - widthMs),
      toMs: Math.max(readWindow.toMs, span.lastAtMs + widthMs),
    },
  };
}

/**
 * Returns a context recording which events this fold step applied, so a caching
 * store can recognise them if the queue redelivers the same batch.
 */
function withAppliedEventIds(
  context: ProjectionStoreContext,
  appliedEventIds: readonly string[],
): ProjectionStoreContext {
  return { ...context, appliedEventIds };
}

/** What makes two events one to a fold: their key, or only their id where the last copy wins. */
function copyTokenOf<State, E extends Event>(
  projection: FoldProjectionDefinition<State, E>,
): (event: Event) => string {
  return projection.options?.lastCopyWins ? (event) => event.id : appliedTokenOf;
}

/** The events a fold takes from a list: the first of each key, or every copy, in list order. */
function foldedCopies<State, E extends Event, Listed extends Event>(
  projection: FoldProjectionDefinition<State, E>,
  events: readonly Listed[],
): Listed[] {
  const tokenOf = copyTokenOf(projection);
  const seen = new Set<string>();
  return events.filter((event) => {
    const token = tokenOf(event);
    if (seen.has(token)) return false;
    seen.add(token);
    return true;
  });
}

/** The delivered events a history read did not return, in arrival order. */
function unreadCopies<State, E extends Event>({
  projection,
  history,
  delivered,
}: {
  projection: FoldProjectionDefinition<State, E>;
  history: readonly Event[];
  delivered: readonly E[];
}): E[] {
  const tokenOf = copyTokenOf(projection);
  const read = new Set(history.map(tokenOf));
  return foldedCopies(projection, delivered.toSorted(compareArrival)).filter(
    (event) => !read.has(tokenOf(event)),
  );
}

/** Every token an applied set may hold for an event: its id and its key. */
function appliedTokensOf(event: Event): string[] {
  const token = appliedTokenOf(event);
  return token === event.id ? [event.id] : [event.id, token];
}

function applyUnseenEvents<State, E extends Event>({
  projection,
  events,
  seen,
  state,
}: {
  projection: FoldProjectionDefinition<State, E>;
  events: readonly Event[];
  seen: Set<string>;
  state: State;
}): { state: State; appliedCount: number } {
  let next = state;
  let appliedCount = 0;
  for (const event of events) {
    const dedupKey = appliedTokenOf(event);
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    next = projection.apply(next, event as E);
    appliedCount++;
  }
  return { state: next, appliedCount };
}

/** The running result of one paged rebuild pass (see `streamRebuild`). */
interface RebuildPass<State> {
  state: State;
  /**
   * The newest applied events by arrival; only the last MAX_APPLIED_EVENT_IDS are stored. Pages
   * come in key order, so the last folded are not the newest: a queued live job finds itself
   * in the stored set only if the newest are kept.
   */
  appliedTail: AppliedArrival[];
  appliedCount: number;
  maxOccurredAt: number;
  seen: Set<string>;
  /** Applied ids the loaded state holds that no page has accounted for yet. */
  unaccounted: Set<string>;
}

function foldIntoRebuildPass<State, E extends Event>({
  projection,
  pass,
  event,
}: {
  projection: FoldProjectionDefinition<State, E>;
  pass: RebuildPass<State>;
  event: E;
}): void {
  pass.state = projection.apply(pass.state, event);
  pass.appliedTail = withAppliedArrival(pass.appliedTail, event);
  pass.appliedCount++;
}

/** Accounts one page against the pass's fences and folds its unseen consumed events. */
async function foldRebuildPage<State, E extends Event>({
  projection,
  consumes,
  pass,
  page,
}: {
  projection: FoldProjectionDefinition<State, E>;
  consumes: (event: E) => boolean;
  pass: RebuildPass<State>;
  page: readonly Event[];
}): Promise<void> {
  const turns = LoopTurns.start();
  for (const event of page) {
    await turns.whenDue();
    for (const token of appliedTokensOf(event)) pass.unaccounted.delete(token);
    pass.maxOccurredAt = Math.max(pass.maxOccurredAt, event.occurredAt ?? 0);
    const token = appliedTokenOf(event);
    if (pass.seen.has(token)) continue;
    pass.seen.add(token);
    if (consumes(event as E)) foldIntoRebuildPass({ projection, pass, event: event as E });
  }
}

/** Closes a paged rebuild pass: the missed events and fences, as `rebuildBatch` decides them. */
async function finishRebuildPass<State, E extends Event>({
  projection,
  consumes,
  pass,
  missed,
  vouching,
  stateFrontierOccurredAtMs,
}: {
  projection: FoldProjectionDefinition<State, E>;
  consumes: (event: E) => boolean;
  pass: RebuildPass<State>;
  missed: readonly E[];
  vouching: readonly E[];
  stateFrontierOccurredAtMs: number;
}): Promise<RebuildPass<State> & { hasGap: boolean }> {
  const turns = LoopTurns.start();
  for (const event of vouching) {
    for (const token of appliedTokensOf(event)) pass.unaccounted.delete(token);
    pass.maxOccurredAt = Math.max(pass.maxOccurredAt, event.occurredAt ?? 0);
  }
  for (const event of foldedCopies(projection, missed.toSorted(compareArrival))) {
    await turns.whenDue();
    const alreadyRead = pass.seen.has(appliedTokenOf(event));
    if (!alreadyRead && consumes(event)) foldIntoRebuildPass({ projection, pass, event });
  }
  const isFrontierMissing =
    stateFrontierOccurredAtMs > 0 && pass.maxOccurredAt < stateFrontierOccurredAtMs;
  return { ...pass, hasGap: pass.unaccounted.size > 0 || isFrontierMissing };
}

// Incremental fold execution: load state, re-fold on miss/out-of-order,
// apply event, store result. See ADR-066 for store-miss and re-fold logic.
/** Whether a batch's earliest event lands before what the persisted state already folded. */
function startsBeforeCheckpoint({
  earliestOccurredAt,
  prevLastOccurred,
}: {
  earliestOccurredAt: unknown;
  prevLastOccurred: unknown;
}): boolean {
  return (
    typeof earliestOccurredAt === "number" &&
    earliestOccurredAt > 0 &&
    typeof prevLastOccurred === "number" &&
    earliestOccurredAt < prevLastOccurred
  );
}

/** The state a rebuild folds onto: init(), with what the fold keeps of the stored state. */
function rebuildBase<State, E extends Event>({
  projection,
  loaded,
}: {
  projection: FoldProjectionDefinition<State, E>;
  loaded: State | null;
}): State {
  const base = projection.init();
  if (loaded === null) return base;
  return { ...base, ...projection.options?.keptOnRebuild?.(loaded) };
}

export class FoldProjectionExecutor {
  /**
   * Events per page for both paged history reads: the streaming store-miss re-fold
   * and the paged hand-off rebuild. 1000 keeps per-page memory small while amortising
   * the round-trip. Injected so tests can force multi-page runs.
   */
  private readonly refoldPageSize: number;

  /** Backoff between re-reads of an incomplete re-fold history. */
  private readonly refoldHistoryRetryDelaysMs: readonly number[];

  /**
   * How many deliveries of a job may hand a store miss back to the queue, to wait for a replica
   * to show the saved state, before the next miss re-folds from the event log. 0 re-folds at once.
   */
  private readonly storeMissRetries: number;

  constructor({
    refoldPageSize = 1000,
    refoldHistoryRetryDelaysMs = [50, 150],
    storeMissRetries = 2,
  }: {
    refoldPageSize?: number;
    refoldHistoryRetryDelaysMs?: readonly number[];
    storeMissRetries?: number;
  } = {}) {
    this.refoldPageSize = refoldPageSize;
    this.refoldHistoryRetryDelaysMs = refoldHistoryRetryDelaysMs;
    this.storeMissRetries = storeMissRetries;
  }

  // Loads state with applied-event-id set for dedup. Windowed read retries
  // unwindowed once to find rows outside window; skipped if trustAbsentMiss set.
  private async loadWithApplied<State, E extends Event>({
    projection,
    key,
    context,
    isStored = false,
  }: {
    projection: FoldProjectionDefinition<State, E>;
    key: string;
    context: ProjectionStoreContext;
    /** The caller knows of a row, so a miss in the window means it is filed outside it. */
    isStored?: boolean;
  }): Promise<{
    state: State | null;
    appliedEventIds: string[];
    miss?: "absent" | "undecodable";
    cacheRead?: FoldCacheRead;
  }> {
    const projectionName = projection.name;
    const store = projection.store;
    const read = async (
      readContext: ProjectionStoreContext,
    ): Promise<{
      state: State | null;
      appliedEventIds: string[];
      miss?: "absent" | "undecodable";
      cacheRead?: FoldCacheRead;
    }> => {
      if (store.getWithApplied) {
        return store.getWithApplied(key, readContext);
      }
      // A get()-only store has no way to say "found but refused", so its empty
      // answer is always an absent miss; stamping it keeps the miss kind uniform
      // for the refold gate and `trustAbsentMiss` downstream.
      const read = await store.get(key, readContext);
      return read.kind === "folded"
        ? { state: read.state, appliedEventIds: [] }
        : { state: null, appliedEventIds: [], miss: "absent" };
    };

    const windowed = await read(context);
    if (windowed.state !== null || context.readWindow === undefined) {
      return windowed;
    }
    // An undecodable row was FOUND and refused, so widening the scope re-reads
    // the same row to refuse it again. Skipping the retry saves an unpruned
    // scan per event per stale aggregate, and keeps the fallback counter
    // meaning "the window missed a live aggregate" rather than absorbing a
    // schema condition that has nothing to do with the window.
    if (windowed.miss === "undecodable") {
      return windowed;
    }
    if (!isStored && this.trustsAbsentMiss(projection)) {
      incrementEsFoldAbsentMissTrustedTotal(projectionName, "fallback_read");
      return windowed;
    }

    // The retry drops the window and bypasses the read cache: the windowed
    // attempt consulted the cache moments ago, so a second cache read is a
    // guaranteed miss that would only skew the cache metrics.
    const { readWindow: _readWindow, ...rest } = context;
    const lookbackStepsMs = projection.options?.readWindow?.fallbackLookbackStepsMs;
    const unwindowed =
      lookbackStepsMs === undefined || context.occurredAtMs === undefined
        ? await read({ ...rest, bypassReadCache: true })
        : await this.readWideningBack({
            read,
            missed: windowed,
            context: { ...rest, bypassReadCache: true },
            anchorMs: context.occurredAtMs,
            toMs: context.readWindow.toMs,
            lookbackStepsMs,
          });
    incrementEsFoldReadWindowFallbackTotal(
      projectionName,
      unwindowed.state !== null ? "recovered" : "absent",
    );
    if (unwindowed.state !== null) warnOfReadOutsideWindow({ projectionName, context });
    // The wider read passes the cache by, so what the first one learned of it is carried on.
    return windowed.cacheRead === undefined
      ? unwindowed
      : { ...unwindowed, cacheRead: windowed.cacheRead };
  }

  /**
   * The bounded fallback a fold declares in place of one unbounded read: windows reaching each
   * step back from the event, narrowest first, stopping at the first row found or refused.
   */
  private async readWideningBack<
    Result extends { state: unknown; miss?: "absent" | "undecodable" },
  >({
    read,
    missed,
    context,
    anchorMs,
    toMs,
    lookbackStepsMs,
  }: {
    read: (readContext: ProjectionStoreContext) => Promise<Result>;
    /** The windowed read's miss, answered when no step is declared. */
    missed: Result;
    context: ProjectionStoreContext;
    anchorMs: number;
    toMs: number;
    lookbackStepsMs: readonly number[];
  }): Promise<Result> {
    let last = missed;
    for (const lookbackMs of lookbackStepsMs) {
      last = await read({ ...context, readWindow: { fromMs: anchorMs - lookbackMs, toMs } });
      if (last.state !== null || last.miss === "undecodable") return last;
    }
    return last;
  }

  /**
   * The applied-event-id set to record at commit: fresh deliveries reset to
   * this batch only; retries must UNION with the loaded set to avoid re-applying
   * events from earlier attempts (silent double-count).
   */
  private appliedIdsForCommit({
    context,
    loadedAppliedIds,
    deliveredIds,
  }: {
    context: ProjectionStoreContext;
    loadedAppliedIds: readonly string[];
    deliveredIds: readonly string[];
  }): string[] {
    // Replace ONLY on the first commit of a fresh delivery (GC); otherwise
    // extend to preserve prior attempts and sub-batches, preventing re-applies.
    const isRetry = (context.deliveryAttempt ?? 1) > 1;
    return mergeAppliedEventIds({
      previous: isRetry || context.isDeliveryContinuation ? loadedAppliedIds : [],
      applied: deliveredIds,
    });
  }

  // Drops events already folded (queue is at-least-once; re-apply would double-count in
  // accumulators). A `lastCopyWins` fold takes them all: a key applied may name an older copy.
  private dropAlreadyApplied<State, E extends Event>({
    projection,
    events,
    appliedEventIds,
    context,
  }: {
    projection: FoldProjectionDefinition<State, E>;
    events: E[];
    appliedEventIds: readonly string[];
    context: ProjectionStoreContext;
  }): E[] {
    if (events.length === 0 || projection.options?.lastCopyWins) return events;
    const projectionName = projection.name;

    if (appliedEventIds.length === 0) {
      // A retry with no record of what an earlier attempt applied cannot tell a
      // redelivery from a fresh event, so everything here is about to be folded
      // on top of state that may already contain it. `dedup_unavailable` counts
      // that this happened; this records how much it is about to re-apply.
      if ((context.deliveryAttempt ?? 1) > 1) {
        observeEsFoldBlindReapplyEvents(projectionName, events.length);
        logger.warn(
          {
            projection: projectionName,
            tenantId: context.tenantId,
            aggregateId: context.aggregateId,
            deliveryAttempt: context.deliveryAttempt,
            reapplying: events.length,
            eventIds: events.slice(0, MAX_LOGGED_EVENT_IDS).map((e) => e.id),
          },
          "Retry has no applied-event-id set — re-folding events that may already be in the stored state (accumulating folds will double-count)",
        );
      }
      return events;
    }

    const applied = new Set(appliedEventIds);
    const fresh = events.filter(
      (event) => !appliedTokensOf(event).some((token) => applied.has(token)),
    );
    const skipped = events.length - fresh.length;

    if (skipped > 0) {
      incrementEsFoldDuplicateEventsSkipped(projectionName, skipped);
      logger.info(
        { projection: projectionName, skipped, delivered: events.length },
        "Skipped redelivered events already folded into the cached state",
      );
    }
    return fresh;
  }

  async execute<State, E extends Event>(
    projection: FoldProjectionDefinition<State, E>,
    event: E,
    context: ProjectionStoreContext,
  ): Promise<State> {
    if (!this.matchesEventTypes(projection, event)) {
      return projection.init();
    }

    const key = context.key ?? context.aggregateId;
    // Anchor the store read to the event's business time. A fold that declared
    // a read window gets its backing read bounded to occurredAt ± widthMs, with
    // the executor retrying unwindowed on a miss (see loadWithApplied).
    const loadContext = withReadHints({ context, event, projection });
    const {
      state: loaded,
      appliedEventIds,
      miss,
      cacheRead,
    } = await this.loadWithApplied({
      projection,
      key,
      context: loadContext,
    });
    const storeContext = withFoldCacheRead(context, cacheRead);
    if (loaded === null) this.assertUndecodableIsRecoverable(projection, miss);

    // A trusted absent miss folds from init() without replaying event_log: the store
    // always writes a row, so no row means nothing was ever committed. `undecodable`
    // does not take this shortcut — there a complete row exists and re-fold is what
    // makes refusing it safe.
    const absentTrusted = loaded === null && miss === "absent" && this.trustsAbsentMiss(projection);
    if (absentTrusted && this.shouldRefoldOnMiss(projection)) {
      incrementEsFoldAbsentMissTrustedTotal(projection.name, "refold");
    }

    const missResult = await this.handleAbsentMiss({
      projection,
      event,
      context: storeContext,
      loaded,
      miss,
      absentTrusted,
      appliedEventIds,
    });
    if (missResult.handled) return missResult.state;

    // A redelivery of an event already folded into the loaded state: the state
    // is already correct, so there is nothing to apply and nothing to write.
    if (
      this.dropAlreadyApplied({
        projection,
        events: [event],
        appliedEventIds,
        context,
      }).length === 0
    ) {
      return loaded ?? projection.init();
    }

    const loadedState = loaded ?? projection.init();

    // Capture the highest occurredAt before applying the new event.
    const prevLastOccurred =
      (loadedState as Record<string, unknown>)[projection.LastEventOccurredAtKey] ?? 0;

    let state = projection.apply(loadedState, event);

    state = await this.applyOutOfOrderRefold({
      projection,
      event,
      context,
      state,
      prevLastOccurred,
      appliedEventIds,
    });

    await projection.store.store(
      state,
      withAppliedEventIds(
        storeContext,
        this.appliedIdsForCommit({
          context,
          loadedAppliedIds: appliedEventIds,
          deliveredIds: [appliedTokenOf(event)],
        }),
      ),
    );
    return state;
  }

  /**
   * The absent-miss branch of `execute`: when nothing loaded and the miss isn't trusted absent,
   * it folds a new aggregate from init or waits for the saved state (`probeBeforeRefold`),
   * else re-folds from scratch and commits.
   */
  private async handleAbsentMiss<State, E extends Event>({
    projection,
    event,
    context,
    loaded,
    miss,
    absentTrusted,
    appliedEventIds,
  }: {
    projection: FoldProjectionDefinition<State, E>;
    event: E;
    context: ProjectionStoreContext;
    loaded: State | null;
    miss: "absent" | "undecodable" | undefined;
    absentTrusted: boolean;
    appliedEventIds: readonly string[];
  }): Promise<{ handled: true; state: State } | { handled: false }> {
    if (loaded !== null || absentTrusted || !this.shouldRefoldOnMiss(projection)) {
      return { handled: false };
    }
    const verdict = await this.probeBeforeRefold({ projection, delivered: [event], context, miss });
    if (verdict === "new") {
      const state = await this.foldNewAggregate({ projection, delivered: [event], context });
      return { handled: true, state };
    }

    const refolded = await this.refoldUpToDelivered(projection, [event], context);
    // The ADR-066 transitional net, made observable: its deletion condition is
    // "it stopped firing", which is otherwise indistinguishable from a
    // regression to the pre-ADR-066 steady state of refolding on every miss.
    incrementEsFoldRefoldOnMissTotal(projection.name, refolded === null ? "absent" : "performed");
    if (refolded !== null) {
      await projection.store.store(
        refolded,
        withAppliedEventIds(
          context,
          this.appliedIdsForCommit({
            context,
            loadedAppliedIds: appliedEventIds,
            deliveredIds: [appliedTokenOf(event)],
          }),
        ),
      );
      return { handled: true, state: refolded };
    }
    this.assertUndecodableWasRebuilt(projection, miss);
    return { handled: false };
  }

  /**
   * Before a store-miss re-fold: `new` when the log shows the latest delivered event and nothing
   * else before it. Otherwise the state likely sits on a lagging replica, so the job retries up to
   * `storeMissRetries` deliveries, then re-folds. Undecodable rows re-fold at once.
   */
  private async probeBeforeRefold<State, E extends Event>({
    projection,
    delivered,
    context,
    miss,
  }: {
    projection: FoldProjectionDefinition<State, E>;
    delivered: readonly E[];
    context: ProjectionStoreContext;
    miss: "absent" | "undecodable" | undefined;
  }): Promise<"new" | "refold"> {
    const deliveryAttempt = context.deliveryAttempt;
    // Outside the queue (replay, inline folds) nothing would retry the job, and a keyed fold's
    // state spans aggregates, so one aggregate's log cannot prove it new.
    if (
      miss !== "absent" ||
      deliveryAttempt === undefined ||
      context.key !== undefined ||
      this.storeMissRetries <= 0
    ) {
      return "refold";
    }
    const probe = projection.eventLogProbe;
    if (!probe) return "refold";

    // New only if nothing outside this delivery precedes its latest event: probing the earliest
    // would miss an event a past job folded between this delivery's first and last.
    const byArrival = delivered.toSorted(compareArrival);
    const latest = byArrival.at(-1)!;
    const shown = await probe({
      tenantId: context.tenantId,
      aggregateId: context.aggregateId,
      event: latest,
      ignoreEventIds: byArrival.slice(0, -1).map((event) => event.id),
    });
    if (shown.hasEvent && !shown.hasEarlierEvents) {
      incrementEsFoldStoreMissProbeTotal(projection.name, "new_aggregate");
      return "new";
    }
    if (deliveryAttempt > this.storeMissRetries) {
      incrementEsFoldStoreMissProbeTotal(projection.name, "refold_after_retries");
      return "refold";
    }
    const missing = shown.hasEarlierEvents ? "state" : "log";
    incrementEsFoldStoreMissProbeTotal(
      projection.name,
      missing === "state" ? "retried_state_not_visible" : "retried_log_not_visible",
    );
    throw new FoldStateNotVisibleError({
      projectionName: projection.name,
      aggregateId: context.aggregateId,
      missing,
      deliveryAttempt,
    });
  }

  /**
   * Folds an aggregate the event log shows nothing before from init() and commits it. Nothing
   * earlier exists, so a redelivered event here rebuilds the same state rather than doubling it.
   */
  private async foldNewAggregate<State, E extends Event>({
    projection,
    delivered,
    context,
  }: {
    projection: FoldProjectionDefinition<State, E>;
    delivered: readonly E[];
    context: ProjectionStoreContext;
  }): Promise<State> {
    let state = projection.init();
    for (const event of delivered) {
      state = projection.apply(state, event);
    }
    await projection.store.store(
      state,
      withAppliedEventIds(
        context,
        this.appliedIdsForCommit({
          context,
          loadedAppliedIds: [],
          deliveredIds: delivered.map(appliedTokenOf),
        }),
      ),
    );
    return state;
  }

  /**
   * The out-of-order re-fold branch of `execute`: fires when occurredAt is STRICTLY
   * LESS than what we've already seen — same occurredAt (==) does NOT re-fold, since
   * arrival order is the correct tiebreaker for events at the same logical instant.
   */
  private async applyOutOfOrderRefold<State, E extends Event>({
    projection,
    event,
    context,
    state,
    prevLastOccurred,
    appliedEventIds,
  }: {
    projection: FoldProjectionDefinition<State, E>;
    event: E;
    context: ProjectionStoreContext;
    state: State;
    prevLastOccurred: unknown;
    appliedEventIds: readonly string[];
  }): Promise<State> {
    const eventOccurredAt = (event as Record<string, unknown>).occurredAt;
    const isOutOfOrder =
      projection.options?.eventOrdering !== "acceptedAt" &&
      typeof eventOccurredAt === "number" &&
      eventOccurredAt > 0 &&
      typeof prevLastOccurred === "number" &&
      eventOccurredAt < prevLastOccurred &&
      canRefold(projection, context);
    if (!isOutOfOrder) return state;

    // CanRefold returns false without an eventLoader.
    const refolded = await this.refoldWithDelivered({
      projection,
      delivered: [event],
      context,
      occurredAtMs: eventOccurredAt as number,
      loadedAppliedIds: appliedEventIds,
      stateFrontierOccurredAtMs: prevLastOccurred as number,
      logFields: { eventType: event.type, eventOccurredAt, prevLastOccurred },
      message: "Out-of-order event detected, re-folding from scratch",
    });
    // An incomplete history read returns null: the loaded state stays the
    // base and the event stays applied on top, out of order but not lost.
    return refolded !== null ? refolded : state;
  }

  /**
   * A batch whose state could not be loaded: refolds from the history when the
   * projection asks for it, after the same probe as the single-event path.
   * Answers the refolded or new state, or none to fold on top.
   */
  private async refoldBatchAfterMiss<State, E extends Event>({
    projection,
    ordered,
    context,
    loaded,
    miss,
    appliedEventIds,
  }: {
    projection: FoldProjectionDefinition<State, E>;
    ordered: E[];
    context: ProjectionStoreContext;
    loaded: State | null;
    miss: Parameters<FoldProjectionExecutor["assertUndecodableWasRebuilt"]>[1];
    appliedEventIds: Parameters<
      FoldProjectionExecutor["appliedIdsForCommit"]
    >[0]["loadedAppliedIds"];
  }): Promise<State[]> {
    if (loaded !== null) return [];
    this.assertUndecodableIsRecoverable(projection, miss);

    // Same trusted-absent shortcut as the single-event path above.
    const absentTrusted = miss === "absent" && this.trustsAbsentMiss(projection);
    if (absentTrusted && this.shouldRefoldOnMiss(projection)) {
      incrementEsFoldAbsentMissTrustedTotal(projection.name, "refold");
    }

    if (!absentTrusted && this.shouldRefoldOnMiss(projection)) {
      const verdict = await this.probeBeforeRefold({
        projection,
        delivered: ordered,
        context,
        miss,
      });
      if (verdict === "new") {
        return [await this.foldNewAggregate({ projection, delivered: ordered, context })];
      }
      const refolded = await this.refoldUpToDelivered(projection, ordered, context);
      // Counted as on the single-event path above.
      incrementEsFoldRefoldOnMissTotal(projection.name, refolded === null ? "absent" : "performed");
      if (refolded !== null) {
        await projection.store.store(
          refolded,
          withAppliedEventIds(
            context,
            this.appliedIdsForCommit({
              context,
              loadedAppliedIds: appliedEventIds,
              deliveredIds: ordered.map(appliedTokenOf),
            }),
          ),
        );
        return [refolded];
      }
      this.assertUndecodableWasRebuilt(projection, miss);
    }
    return [];
  }

  /**
   * Applies a batch of events in one load/store cycle (O(n) vs O(n²)).
   * Re-folds from scratch if the earliest event is out-of-order.
   */
  async executeBatch<State, E extends Event>(
    projection: FoldProjectionDefinition<State, E>,
    events: E[],
    context: ProjectionStoreContext,
  ): Promise<State> {
    const matching = events.filter((event) => this.matchesEventTypes(projection, event));
    if (matching.length === 0) {
      return projection.init();
    }
    if (matching.length === 1) {
      return this.execute(projection, matching[0]!, context);
    }

    // Most folds follow business time. Lifecycle folds may instead select the
    // canonical accepted cursor so a backdated transition cannot jump ahead of
    // an event the log accepted first. Duplicates under one key collapse first,
    // unless the last copy wins: those fold in turn, as they would one by one.
    const ordered = foldedCopies(projection, matching.toSorted(compareArrival)).toSorted((a, b) =>
      compareFoldEvents(projection, a, b),
    );

    const key = context.key ?? context.aggregateId;
    // Anchor the read to the batch's earliest event (any event in the batch is
    // for the same aggregate, so it anchors the same partition window; the
    // unwindowed retry covers a batch that somehow spans wider than widthMs).
    // The empty batch returned above, so ordered has at least one event.
    const loadContext = withReadHints({
      context,
      event: ordered[0]!,
      projection,
    });
    const {
      state: loaded,
      appliedEventIds,
      miss,
      cacheRead,
    } = await this.loadWithApplied({
      projection,
      key,
      context: loadContext,
    });
    const storeContext = withFoldCacheRead(context, cacheRead);
    const refoldedOnMiss = await this.refoldBatchAfterMiss({
      projection,
      ordered,
      context: storeContext,
      loaded,
      miss,
      appliedEventIds,
    });
    if (refoldedOnMiss.length > 0) return refoldedOnMiss[0]!;

    const fresh = this.dropAlreadyApplied({
      projection,
      events: ordered,
      appliedEventIds,
      context,
    });
    // Every event in the batch was a redelivery — the loaded state already
    // reflects them all, so re-storing it would only churn the durable row.
    const loadedState = loaded ?? projection.init();
    if (fresh.length === 0) return loadedState;

    const prevLastOccurred =
      (loadedState as Record<string, unknown>)[projection.LastEventOccurredAtKey] ?? 0;
    const earliestOccurredAt = (fresh[0] as Record<string, unknown>).occurredAt;

    // Out-of-order vs the persisted checkpoint: the batch starts earlier than
    // what we've already folded. Re-fold from scratch when we can load the full
    // history AND the projection still gains something by replaying it;
    // otherwise apply the batch on top (matches the single-event executor's
    // degraded behavior when no eventLoader exists).
    const isOutOfOrder =
      projection.options?.eventOrdering !== "acceptedAt" &&
      startsBeforeCheckpoint({ earliestOccurredAt, prevLastOccurred });

    let state = loadedState;
    let refolded: State | null = null;
    if (isOutOfOrder && typeof earliestOccurredAt === "number" && canRefold(projection, context)) {
      // CanRefold returns false without an eventLoader.
      // `ordered`, not `fresh`: the replay discards the loaded state, so a
      // redelivered event the history read misses has to be folded in too.
      refolded = await this.refoldWithDelivered({
        projection,
        delivered: ordered,
        context,
        occurredAtMs: earliestOccurredAt,
        loadedAppliedIds: appliedEventIds,
        stateFrontierOccurredAtMs: typeof prevLastOccurred === "number" ? prevLastOccurred : 0,
        logFields: {
          batchSize: ordered.length,
          earliestOccurredAt,
          prevLastOccurred,
        },
        message: "Out-of-order batch detected, re-folding from scratch",
      });
    }
    if (refolded !== null) {
      state = refolded;
    } else {
      // No replay, or the history read was incomplete (null): the loaded
      // state stays the base and the batch is applied on top, out of order
      // but with nothing already folded thrown away.
      for (const event of fresh) {
        state = projection.apply(state, event);
      }
    }

    await projection.store.store(
      state,
      withAppliedEventIds(
        storeContext,
        this.appliedIdsForCommit({
          context,
          loadedAppliedIds: appliedEventIds,
          // `ordered`, not `fresh`: an id dropped as already-applied is still
          // an id the state being committed absorbs, so the set must keep
          // vouching for it. Recording only the freshly-folded ids EVICTS a
          // redelivered id that rode along, and whoever sees it next folds it
          // a second time (#6578).
          deliveredIds: ordered.map(appliedTokenOf),
        }),
      ),
    );
    return state;
  }

  /**
   * Refolds one aggregate from the events its log still holds after an erasure (ADR-217 §13). The
   * old state is deleted first, so no older row version or cache entry keeps erased content. With
   * no events left, a store that cannot delete refuses by name.
   */
  async refoldRemaining<State, E extends Event>(
    projection: FoldProjectionDefinition<State, E>,
    context: ErasedStateContext,
  ): Promise<{ refolded: number }> {
    if (!projection.eventLoader) {
      throw new ConfigurationError(
        "FoldProjectionExecutor.refoldRemaining",
        `Fold "${projection.name}" has no event loader, so it cannot refold an aggregate.`,
      );
    }
    incrementEsProjectionRebuildTotal({
      projectionKind: "fold",
      projectionName: projection.name,
      reason: "erasure",
    });
    // The replica that answers may still have the erased events in its parts, and may not know of
    // their delete yet: it is asked to apply the deletes it knows, and the rest is left out here.
    const history = await projection.eventLoader({
      tenantId: String(context.tenantId),
      aggregateId: context.aggregateId,
      shouldApplyDeletes: true,
    });
    const consumes = projectionConsumes<E, Event>(projection);
    const erased = (context.erased ?? []).map(eventEraseScope);
    const left = history
      .filter(consumes)
      .filter(
        ({ id, data }) =>
          !erased.some((scope) => isErasedBy({ scope, eventId: id, payload: data })),
      );
    const events = foldedCopies(projection, left).toSorted((a, b) =>
      compareFoldEvents(projection, a, b),
    );
    if (events.length === 0 && !projection.store.delete) {
      throw new ConfigurationError(
        "FoldProjectionExecutor.refoldRemaining",
        `Fold "${projection.name}" has no events left for ${context.aggregateId} and its store cannot delete.`,
      );
    }
    await projection.store.delete?.(context.aggregateId, context);
    if (events.length === 0) return { refolded: 0 };
    let state = projection.init();
    for (const event of events) state = projection.apply(state, event);
    await projection.store.store(
      state,
      withAppliedEventIds(
        context,
        mergeAppliedEventIds({ previous: [], applied: events.map(appliedTokenOf) }),
      ),
    );
    return { refolded: events.length };
  }

  /**
   * Rebuilds one aggregate's state from its whole history, for a hand-off that
   * missed `missed`. It runs as a job in the aggregate's own lane, so no live
   * fold races it; the stored applied set lets a queued live event skip itself.
   */
  async rebuild<State, E extends Event>(
    projection: FoldProjectionDefinition<State, E>,
    missed: E,
    context: ProjectionStoreContext,
  ): Promise<State> {
    return this.rebuildBatch(projection, { missed: [missed] }, context);
  }

  /**
   * `rebuild` for several missed events of one aggregate, from one read of its history. The
   * read reaches back from the earliest of them, so it holds what each one's own would; the
   * aggregate's `span`, where known, takes it and the read of the stored state as far as needed.
   */
  async rebuildBatch<State, E extends Event>(
    projection: FoldProjectionDefinition<State, E>,
    { missed, span }: { missed: readonly E[]; span?: AggregateSpan | undefined },
    context: ProjectionStoreContext,
  ): Promise<State> {
    const key = context.key ?? context.aggregateId;
    const earliest = missed.reduce((a, b) => (b.occurredAt < a.occurredAt ? b : a));
    const {
      state: loaded,
      appliedEventIds,
      cacheRead,
    } = await this.loadWithApplied({
      projection,
      key,
      context: withSpan({
        context: withReadHints({ context, event: earliest, projection }),
        widthMs: projection.options?.readWindow?.widthMs ?? 0,
        span,
      }),
      // A span is known of an aggregate that another command wrote to before.
      isStored: span !== undefined,
    });
    const storeContext = withFoldCacheRead(context, cacheRead);
    incrementEsProjectionRebuildTotal({
      projectionKind: "fold",
      projectionName: projection.name,
      reason: "missed_handoff",
    });
    const frontier =
      typeof loaded === "object" && loaded !== null
        ? Reflect.get(loaded, projection.LastEventOccurredAtKey)
        : 0;
    // A missed event whose key the stored set already holds is a redelivery of
    // the copy that arrived first. It must not vouch for that key, or a history
    // read lagging behind the log would fold it in the first copy's place: only
    // the log can account for the key, and the rebuild retries until it does.
    const applied = new Set(appliedEventIds);
    const redeliversAppliedKey = missed.some((event) => {
      const token = appliedTokenOf(event);
      return token !== event.id && applied.has(token);
    });
    // Only the earliest vouches otherwise, so a later one cannot hide a history that lags
    // behind the stored state: the batch is fenced as strictly as each event alone.
    const vouching = redeliversAppliedKey ? [] : [earliest];
    const readFromMs = Math.min(earliest.occurredAt, span?.firstAtMs ?? earliest.occurredAt);
    if (readsKeyOrderedPages(projection)) {
      return this.streamRebuild({
        projection,
        missed,
        base: rebuildBase({ projection, loaded }),
        readFrom: { ...earliest, occurredAt: readFromMs },
        vouching,
        context: storeContext,
        loadedAppliedIds: appliedEventIds,
        stateFrontierOccurredAtMs: typeof frontier === "number" ? frontier : 0,
      });
    }
    const { history, gap } = await this.readHistoryUntilComplete({
      projection,
      delivered: vouching,
      context,
      occurredAtMs: readFromMs,
      loadedAppliedIds: appliedEventIds,
      stateFrontierOccurredAtMs: typeof frontier === "number" ? frontier : 0,
    });
    if (gap) {
      throw new Error(
        `Rebuild of ${projection.name} for aggregate ${context.aggregateId} read an incomplete history; retrying`,
      );
    }
    const consumes = projectionConsumes<E, Event>(projection);
    // By key, unless the last copy wins: a redelivery under a new id is the event the log kept.
    const unread = unreadCopies({ projection, history, delivered: missed }).filter(consumes);
    const combined = [...history.filter(consumes), ...unread].toSorted((a, b) =>
      compareFoldEvents(projection, a, b),
    );
    let state = rebuildBase({ projection, loaded });
    const turns = LoopTurns.start();
    for (const event of combined) {
      await turns.whenDue();
      state = projection.apply(state, event);
    }
    await projection.store.store(
      state,
      withAppliedEventIds(
        storeContext,
        mergeAppliedEventIds({ previous: [], applied: combined.map(appliedTokenOf) }),
      ),
    );
    logger.info(
      {
        projection: projection.name,
        aggregateId: context.aggregateId,
        tenantId: context.tenantId,
        missedEventCount: missed.length,
        missedEventIds: missed.slice(0, MAX_LOGGED_EVENT_IDS).map((event) => event.id),
        rebuiltEventCount: combined.length,
      },
      "Rebuilt the aggregate for a missed hand-off",
    );
    return state;
  }

  /**
   * `rebuildBatch` a page at a time, so a huge aggregate's history never meets ClickHouse's
   * per-query memory limit in one read. Page order is immaterial to an order-insensitive
   * fold; the `readHistoryUntilComplete` fences still apply, tracked across pages.
   */
  private async streamRebuild<State, E extends Event>(request: {
    projection: FoldProjectionDefinition<State, E>;
    missed: readonly E[];
    base: State;
    readFrom: E;
    vouching: readonly E[];
    context: ProjectionStoreContext;
    loadedAppliedIds: readonly string[];
    stateFrontierOccurredAtMs: number;
  }): Promise<State> {
    const { projection, missed, context } = request;
    let pass = await this.streamHistoryForRebuild(request);
    for (const delayMs of this.refoldHistoryRetryDelaysMs) {
      if (!pass.hasGap) break;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      pass = await this.streamHistoryForRebuild(request);
    }
    if (pass.hasGap) {
      throw new Error(
        `Rebuild of ${projection.name} for aggregate ${context.aggregateId} read an incomplete history; retrying`,
      );
    }
    await projection.store.store(
      pass.state,
      withAppliedEventIds(
        context,
        mergeAppliedEventIds({
          previous: [],
          applied: newestApplied(pass.appliedTail).map(({ token }) => token),
        }),
      ),
    );
    logger.info(
      {
        projection: projection.name,
        aggregateId: context.aggregateId,
        tenantId: context.tenantId,
        missedEventCount: missed.length,
        missedEventIds: missed.slice(0, MAX_LOGGED_EVENT_IDS).map((event) => event.id),
        rebuiltEventCount: pass.appliedCount,
        streamed: true,
      },
      "Rebuilt the aggregate for a missed hand-off",
    );
    return pass.state;
  }

  /** One paged pass over the history for `streamRebuild`: the folded state and its fences. */
  private async streamHistoryForRebuild<State, E extends Event>({
    projection,
    missed,
    base,
    readFrom,
    vouching,
    context,
    loadedAppliedIds,
    stateFrontierOccurredAtMs,
  }: {
    projection: FoldProjectionDefinition<State, E>;
    missed: readonly E[];
    base: State;
    /** Names when the aggregate's history starts. */
    readFrom: E;
    vouching: readonly E[];
    context: ProjectionStoreContext;
    loadedAppliedIds: readonly string[];
    stateFrontierOccurredAtMs: number;
  }): Promise<RebuildPass<State> & { hasGap: boolean }> {
    // Upper bound past every event, so queued live jobs skip themselves on the applied
    // set. `occurredAt` is where the history starts: it is the only predicate that prunes
    // partitions on the paged read, and zeroing it makes every page a full cold scan.
    const logHead: E = { ...readFrom, createdAt: Number.MAX_SAFE_INTEGER };
    const consumes = projectionConsumes<E, Event>(projection);
    const pass: RebuildPass<State> = {
      state: base,
      appliedTail: [],
      appliedCount: 0,
      maxOccurredAt: 0,
      seen: new Set(),
      unaccounted: new Set(loadedAppliedIds),
    };
    for await (const page of this.historyPages({
      projection,
      context,
      upToEvent: logHead,
      reader: "streamRebuild",
    })) {
      await foldRebuildPage({ projection, consumes, pass, page });
    }
    return finishRebuildPass({
      projection,
      consumes,
      pass,
      missed,
      vouching,
      stateFrontierOccurredAtMs,
    });
  }

  /**
   * The aggregate's history up to `upToEvent`, one `refoldPageSize` page at a time, in page
   * order (see `EventLogPageCursor`). The page bound only stops a cursor that never advances.
   * Callers guard `eventLoaderUpToPaged`.
   */
  private async *historyPages<State, E extends Event>({
    projection,
    context,
    upToEvent,
    reader,
  }: {
    projection: FoldProjectionDefinition<State, E>;
    context: ProjectionStoreContext;
    upToEvent: E;
    reader: string;
  }): AsyncGenerator<readonly Event[]> {
    const MAX_PAGES = 100_000;
    let after: EventLogPageCursor | undefined;
    for (let pageCount = 1; pageCount <= MAX_PAGES; pageCount++) {
      const page = await projection.eventLoaderUpToPaged!({
        tenantId: context.tenantId,
        aggregateId: context.aggregateId,
        upToEvent,
        after,
        limit: this.refoldPageSize,
      });
      if (page.length > 0) yield page;
      after = eventLogPageCursorAfter(page);
      if (!after || page.length < this.refoldPageSize) return;
    }
    throw new Error(
      `${reader} exceeded ${MAX_PAGES} pages for aggregate ${context.aggregateId} — possible non-advancing cursor`,
    );
  }

  /**
   * Out-of-order re-fold: replays the aggregate's history, detecting incomplete
   * reads via applied-id and occurred-at fences. Returns null if fences fail
   * after retry, leaving delivery applied on top of the loaded state.
   */
  private async refoldWithDelivered<State, E extends Event>({
    projection,
    delivered,
    context,
    occurredAtMs,
    loadedAppliedIds,
    stateFrontierOccurredAtMs,
    logFields,
    message,
  }: {
    projection: FoldProjectionDefinition<State, E>;
    delivered: readonly E[];
    context: ProjectionStoreContext;
    occurredAtMs: number;
    /** Event ids the loaded state was committed with (the previous batch). */
    loadedAppliedIds: readonly string[];
    /** The loaded state's occurred-at high-water mark, 0 when unknown. */
    stateFrontierOccurredAtMs: number;
    logFields: Record<string, unknown>;
    message: string;
  }): Promise<State | null> {
    const { history, gap } = await this.readHistoryUntilComplete({
      projection,
      delivered,
      context,
      occurredAtMs,
      loadedAppliedIds,
      stateFrontierOccurredAtMs,
    });
    if (gap) {
      incrementEsFoldRefoldTotal(projection.name, "incomplete");
      // An error: no later retry re-folds this delivery, so the state may stay
      // out of order. Applied sets now record idempotency keys, so a set from
      // before that, naming an id the log collapsed into its twin, is the
      // expected residual; it ages out as the aggregate commits again.
      logger.error(
        {
          projection: projection.name,
          aggregateId: context.aggregateId,
          tenantId: context.tenantId,
          ...logFields,
          refoldEventCount: history.length,
          missingAppliedIds: gap.missingAppliedIds.slice(0, MAX_LOGGED_EVENT_IDS),
          isFrontierMissing: gap.isFrontierMissing,
          stateFrontierOccurredAtMs,
        },
        "Re-fold history read stayed incomplete after retries; keeping the loaded state and applying the delivery on top",
      );
      return null;
    }

    // By key, unless the last copy wins: a redelivery under a new id defers to the log's copy.
    const missing = unreadCopies({ projection, history, delivered });
    const combined = [...(history as E[]), ...missing].toSorted((a, b) =>
      compareFoldEvents(projection, a, b),
    );

    logger.info(
      {
        projection: projection.name,
        aggregateId: context.aggregateId,
        tenantId: context.tenantId,
        ...logFields,
        refoldEventCount: history.length,
        missingDeliveredCount: missing.length,
      },
      message,
    );
    if (missing.length > 0) {
      logger.warn(
        {
          projection: projection.name,
          aggregateId: context.aggregateId,
          tenantId: context.tenantId,
          missingEventIds: missing.map((e) => e.id).slice(0, MAX_LOGGED_EVENT_IDS),
        },
        "Re-fold history read did not return a delivered event; folding it in from the delivery",
      );
    }

    let state = projection.init();
    for (const e of combined) {
      state = projection.apply(state, e);
    }
    return state;
  }

  /**
   * Reads the aggregate's history, re-reading on a short backoff while a fence still
   * reports a gap (see `historyReadGap`). Returns the last read with the gap that
   * stands after retries, null once the read covers everything the loaded state holds.
   */
  private async readHistoryUntilComplete<State, E extends Event>({
    projection,
    delivered,
    context,
    occurredAtMs,
    loadedAppliedIds,
    stateFrontierOccurredAtMs,
  }: {
    projection: FoldProjectionDefinition<State, E>;
    delivered: readonly E[];
    context: ProjectionStoreContext;
    occurredAtMs: number;
    loadedAppliedIds: readonly string[];
    stateFrontierOccurredAtMs: number;
  }): Promise<{
    history: Event[];
    gap: HistoryReadGap | null;
  }> {
    const loadHistory = () =>
      // Callers guard eventLoader is set (canRefold).
      projection.eventLoader!({
        tenantId: context.tenantId,
        aggregateId: context.aggregateId,
        occurredAtMs,
      });
    const gapOf = (history: readonly Event[]) =>
      this.historyReadGap({
        history,
        delivered,
        loadedAppliedIds,
        stateFrontierOccurredAtMs,
      });

    let history = await loadHistory();
    let gap = gapOf(history);
    for (const delayMs of this.refoldHistoryRetryDelaysMs) {
      if (!gap) break;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      history = await loadHistory();
      gap = gapOf(history);
    }
    return { history, gap };
  }

  /**
   * Returns missing applied ids or occurred-at checkpoint; null when the read
   * is complete enough to replay (fences against read lag only).
   */
  private historyReadGap<E extends Event>({
    history,
    delivered,
    loadedAppliedIds,
    stateFrontierOccurredAtMs,
  }: {
    history: readonly Event[];
    delivered: readonly E[];
    loadedAppliedIds: readonly string[];
    stateFrontierOccurredAtMs: number;
  }): HistoryReadGap | null {
    // An applied token is accounted for by an event carrying it as its id or
    // as its idempotency key: the read returns one event per key, which need
    // not be the one this fold applied.
    const accounted = new Set<string>();
    for (const e of [...history, ...delivered]) {
      for (const token of appliedTokensOf(e)) accounted.add(token);
    }
    const missingAppliedIds = loadedAppliedIds.filter((id) => !accounted.has(id));

    let maxOccurredAt = 0;
    for (const e of history) {
      maxOccurredAt = Math.max(maxOccurredAt, e.occurredAt ?? 0);
    }
    for (const e of delivered) {
      maxOccurredAt = Math.max(maxOccurredAt, e.occurredAt ?? 0);
    }
    const isFrontierMissing =
      stateFrontierOccurredAtMs > 0 && maxOccurredAt < stateFrontierOccurredAtMs;

    if (missingAppliedIds.length === 0 && !isFrontierMissing) return null;
    return { missingAppliedIds, isFrontierMissing };
  }

  /**
   * Whether the projection cares about this event. An empty `eventTypes` list
   * means the projection subscribes to every event type.
   */
  private matchesEventTypes<State, E extends Event>(
    projection: FoldProjectionDefinition<State, E>,
    event: E,
  ): boolean {
    return projection.eventTypes.length === 0 || projection.eventTypes.includes(event.type);
  }

  private shouldRefoldOnMiss<State, E extends Event>(
    projection: FoldProjectionDefinition<State, E>,
  ): boolean {
    return (
      projection.options?.refoldOnStoreMiss === true && projection.eventLoaderUpTo !== undefined
    );
  }

  /** Whether this fold declares an absent store read authoritative. */
  private trustsAbsentMiss<State, E extends Event>(
    projection: FoldProjectionDefinition<State, E>,
  ): boolean {
    return projection.options?.trustAbsentMiss === true;
  }

  /**
   * Refuse folding onto init() when an undecodable row exists; refolding from
   * event_log is the only safe recovery. Without it, corruption (partial state
   * stamped at current version) becomes permanent and undetectable.
   */
  private assertUndecodableIsRecoverable<State, E extends Event>(
    projection: FoldProjectionDefinition<State, E>,
    miss: "absent" | "undecodable" | undefined,
  ): void {
    if (miss !== "undecodable" || this.shouldRefoldOnMiss(projection)) return;
    throw new Error(
      `Fold projection "${projection.name}" read back a row it cannot decode and has no re-fold path ` +
        `(refoldOnStoreMiss=${String(projection.options?.refoldOnStoreMiss)}, ` +
        `eventLoaderUpTo=${projection.eventLoaderUpTo === undefined ? "unwired" : "wired"}). ` +
        `Refusing to fold onto an empty state, which would overwrite the committed row with a partial ` +
        `one stamped at the current version.`,
    );
  }

  /**
   * The second half of the undecodable guard: the rebuild must have produced
   * something. A null return is also corruption for undecodable misses.
   */
  private assertUndecodableWasRebuilt<State, E extends Event>(
    projection: FoldProjectionDefinition<State, E>,
    miss: "absent" | "undecodable" | undefined,
  ): void {
    if (miss !== "undecodable") return;
    throw new Error(
      `Fold projection "${projection.name}" read back a row it cannot decode, and re-folding it from the event log ` +
        `produced no state (empty or unavailable history). Refusing to fold onto an empty state, which would ` +
        `overwrite the committed row with a partial one stamped at the current version.`,
    );
  }

  /**
   * Store-miss re-fold: rebuild from history up to the delivered event, then
   * apply any event the read missed. Returns null on empty history (init+apply).
   */
  private async refoldUpToDelivered<State, E extends Event>(
    projection: FoldProjectionDefinition<State, E>,
    delivered: E[],
    context: ProjectionStoreContext,
  ): Promise<State | null> {
    incrementEsProjectionRebuildTotal({
      projectionKind: "fold",
      projectionName: projection.name,
      reason: "store_miss",
    });
    const upToEvent = delivered.reduce((latest, e) => {
      if (e.createdAt !== latest.createdAt) {
        return e.createdAt > latest.createdAt ? e : latest;
      }
      return e.id > latest.id ? e : latest;
    });

    // Stream the re-fold page-by-page when order-insensitive and a paginated loader is
    // wired, bounding memory for a huge aggregate (100k+ events). Gated on
    // refoldOnOutOfOrder: false since paged results arrive in key order, not time order.
    if (readsKeyOrderedPages(projection)) {
      return this.streamRefoldUpToDelivered({ projection, delivered, context, upToEvent });
    }

    const history = await projection.eventLoaderUpTo!({
      tenantId: context.tenantId,
      aggregateId: context.aggregateId,
      upToEvent,
    });
    if (history.length === 0) return null;

    logger.info(
      {
        projection: projection.name,
        aggregateId: context.aggregateId,
        tenantId: context.tenantId,
        deliveredCount: delivered.length,
        refoldEventCount: history.length,
      },
      "Store miss with refoldOnStoreMiss — re-folding from the event log",
    );

    // Merge delivered events the history read missed back into the fold's
    // declared order before folding — a tail append could let an event that
    // belongs in the middle overwrite last-write-wins fields.
    // By key, unless the last copy wins: a redelivery under a new id defers to the log's copy.
    const missing = unreadCopies({ projection, history, delivered });
    const combined = [...(history as E[]), ...missing].toSorted((a, b) =>
      compareFoldEvents(projection, a, b),
    );
    let state = projection.init();
    for (const e of combined) {
      state = projection.apply(state, e);
    }
    return state;
  }

  /**
   * Streaming store-miss re-fold for order-insensitive folds: pages the
   * history, deduping across page boundaries. Bounded working set (one page)
   * vs unbounded array path; applies missing delivered events on top.
   */
  private async streamRefoldUpToDelivered<State, E extends Event>({
    projection,
    delivered,
    context,
    upToEvent,
  }: {
    projection: FoldProjectionDefinition<State, E>;
    delivered: E[];
    context: ProjectionStoreContext;
    upToEvent: E;
  }): Promise<State | null> {
    const seen = new Set<string>();
    let state = projection.init();
    let refoldEventCount = 0;

    for await (const page of this.historyPages({
      projection,
      context,
      upToEvent,
      reader: "streamRefoldUpToDelivered",
    })) {
      const applied = applyUnseenEvents({ projection, events: page, seen, state });
      state = applied.state;
      refoldEventCount += applied.appliedCount;
    }

    if (refoldEventCount === 0) return null;

    logger.info(
      {
        projection: projection.name,
        aggregateId: context.aggregateId,
        tenantId: context.tenantId,
        deliveredCount: delivered.length,
        refoldEventCount,
        streamed: true,
      },
      "Store miss with refoldOnStoreMiss — streamed re-fold from the event log",
    );

    for (const event of delivered) {
      const dedupKey = appliedTokenOf(event);
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      state = projection.apply(state, event);
    }

    return state;
  }
}
