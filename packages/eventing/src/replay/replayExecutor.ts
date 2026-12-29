import { createTenantId } from "../domain/tenantId.ts";
import type { Event } from "../domain/types.ts";
import {
  type AppliedArrival,
  newestApplied,
  withAppliedArrival,
} from "../projections/appliedToken.ts";
import type { FoldProjectionDefinition } from "../projections/foldProjection.types.ts";
import type {
  BulkAppendContext,
  MapProjectionDefinition,
} from "../projections/mapProjection.types.ts";
import type { ProjectionStoreContext } from "../projections/projectionStoreContext.ts";
import { projectionConsumes } from "../projections/sealedProjection.ts";
import type {
  StateProjectionDefinition,
  StoredProjection,
} from "../projections/stateProjection.types.ts";
import { applyStateEvent } from "../projections/stateProjectionExecutor.ts";
import type { RetentionPolicy, RetentionPolicyResolver } from "../runtime.types.ts";
import type { ReplayEvent } from "./replayEventSource.ts";

/** Default number of projection entries per ClickHouse INSERT batch. */
export const DEFAULT_WRITE_BATCH_SIZE = 5000;

/** Resolves a tenant's effective retention for a replay-built store context. */
export type ReplayRetentionResolver = (tenantId: string) => Promise<RetentionPolicy | null>;

/**
 * Wrap a {@link RetentionPolicyResolver} in a per-instance, promise-caching
 * lookup so each tenant resolves at most once per accumulator. Returns `null`
 * absent a resolver; the store then stamps the platform default, never indefinite.
 */
function makeRetentionResolver(resolver?: RetentionPolicyResolver): ReplayRetentionResolver {
  const cache = new Map<string, Promise<RetentionPolicy | null>>();
  return (tenantId: string) => {
    if (!resolver) return Promise.resolve(null);
    let pending = cache.get(tenantId);
    if (!pending) {
      pending = resolver.resolve(tenantId);
      cache.set(tenantId, pending);
    }
    return pending;
  };
}

/** Runs right before each store call: a replay fences its writes with it (its lease check). */
export type ReplayBeforeWrite = () => Promise<void>;

const noFence: ReplayBeforeWrite = async () => {};

/** What the replay engine drives, whatever state or record type the projection folds into. */
export interface ReplayAccumulator {
  readonly processed: number;
  readonly apply: (event: ReplayEvent) => void;
  readonly flush: () => Promise<void>;
}

export interface MapReplayAccumulator extends ReplayAccumulator {
  readonly drainIfNeeded: () => Promise<void> | undefined;
}

/** A replayed row as the domain event its projection folds; its tenant is parsed. */
function toDomainEvent(event: ReplayEvent): Event {
  return { ...event, tenantId: createTenantId(event.tenantId) };
}

/**
 * Composite key: `${tenantId}::${projectionKey}` — ensures tenant isolation
 * even when two tenants share the same aggregateId.
 */
function tenantScopedKey(tenantId: string, projectionKey: string): string {
  return `${tenantId}::${projectionKey}`;
}

/**
 * Accumulates fold state incrementally as events are fed in one at a time.
 * Memory is bounded by the number of unique (tenantId, projectionKey) pairs,
 * NOT by the total number of events — events are applied and GC'd immediately.
 */
export class FoldAccumulator<State, E extends Event = Event> {
  private keyStates = new Map<string, State>();
  private keyAggregateIds = new Map<string, string>();
  private keyTenantIds = new Map<string, string>();
  /** Each key's newest folded events, stored as its applied set so redelivery is not re-folded. */
  private keyApplied = new Map<string, AppliedArrival[]>();
  private touchedKeys = new Set<string>();
  private _processed = 0;
  private readonly eventTypeSet: Set<string>;
  private readonly resolveRetention: ReplayRetentionResolver;
  private readonly consumes: (event: Event) => event is Event & E;
  private readonly beforeWrite: ReplayBeforeWrite;
  private readonly leavesNoCopy: boolean;

  constructor(
    private readonly projection: FoldProjectionDefinition<State, E>,
    opts?: {
      retentionResolver?: RetentionPolicyResolver;
      beforeWrite?: ReplayBeforeWrite;
      /** Whether the written states stay out of the fold cache. */
      leavesNoCopy?: boolean;
    },
  ) {
    this.leavesNoCopy = opts?.leavesNoCopy ?? false;
    this.eventTypeSet = new Set(projection.eventTypes);
    this.consumes = projectionConsumes<E, Event>(projection);
    this.resolveRetention = makeRetentionResolver(opts?.retentionResolver);
    this.beforeWrite = opts?.beforeWrite ?? noFence;
  }

  get processed(): number {
    return this._processed;
  }

  apply(event: ReplayEvent): void {
    // The replay engine loads events for the union of all selected
    // projections' event types, so each accumulator must drop events its own
    // projection doesn't accept — otherwise apply() gets fed types it never
    // declared and corrupts or crashes.
    if (!this.eventTypeSet.has(event.type)) return;

    const domainEvent = toDomainEvent(event);
    if (!this.consumes(domainEvent)) return;
    const projectionKey = this.projection.key?.(domainEvent) ?? event.aggregateId;
    const scopedKey = tenantScopedKey(event.tenantId, projectionKey);

    // ADR-022: events arrive already leaned — rowToEvent applies
    // leanForProjection once at materialization, matching the live dispatch
    // interposition, so replay and live produce byte-identical state without
    // re-leaning per (event × projection) here.
    const state = this.keyStates.get(scopedKey) ?? this.projection.init();
    const newState = this.projection.apply(state, domainEvent);
    this.keyStates.set(scopedKey, newState);
    this.keyApplied.set(
      scopedKey,
      withAppliedArrival(this.keyApplied.get(scopedKey) ?? [], domainEvent),
    );
    this.keyAggregateIds.set(scopedKey, event.aggregateId);
    this.keyTenantIds.set(scopedKey, event.tenantId);
    this.touchedKeys.add(scopedKey);
    this._processed++;
  }

  async flush(writeBatchSize = DEFAULT_WRITE_BATCH_SIZE): Promise<void> {
    if (this.touchedKeys.size === 0) return;
    if (writeBatchSize <= 0) throw new Error("writeBatchSize must be > 0");

    // Group by tenant so each CH INSERT targets a single tenant
    const byTenant = new Map<string, { state: State; context: ProjectionStoreContext }[]>();

    for (const scopedKey of this.touchedKeys) {
      const tenantId = this.keyTenantIds.get(scopedKey)!;
      const aggregateId = this.keyAggregateIds.get(scopedKey)!;
      const projectionKey = scopedKey.slice(tenantId.length + 2);

      const state = this.keyStates.get(scopedKey);
      if (state === undefined) continue;
      const context: ProjectionStoreContext = {
        aggregateId,
        tenantId: createTenantId(tenantId),
        key: projectionKey,
        // Stamp resolved retention so replay-rebuilt rows honour the tenant's
        // policy, matching the live dispatch path (buildStoreContext).
        retentionPolicy: await this.resolveRetention(tenantId),
        isReplay: true,
        ...(this.leavesNoCopy && { leavesNoCopy: true }),
        appliedEventIds: newestApplied(this.keyApplied.get(scopedKey) ?? []).map(
          ({ token }) => token,
        ),
      };
      const entry = { state, context };

      let list = byTenant.get(tenantId);
      if (!list) {
        list = [];
        byTenant.set(tenantId, list);
      }
      list.push(entry);
    }

    for (const entries of byTenant.values()) {
      await storeFoldEntries({
        store: this.projection.store,
        entries,
        writeBatchSize,
        beforeWrite: this.beforeWrite,
      });
    }
  }
}

/** One tenant's folded states, in `storeBatch` chunks or one `store` call at a time. */
async function storeFoldEntries<State>({
  store,
  entries,
  writeBatchSize,
  beforeWrite,
}: {
  store: FoldProjectionDefinition<State, Event>["store"];
  entries: { state: State; context: ProjectionStoreContext }[];
  writeBatchSize: number;
  beforeWrite: ReplayBeforeWrite;
}): Promise<void> {
  if (store.storeBatch) {
    for (let i = 0; i < entries.length; i += writeBatchSize) {
      await beforeWrite();
      await store.storeBatch(entries.slice(i, i + writeBatchSize));
    }
    return;
  }
  for (const entry of entries) {
    await beforeWrite();
    await store.store(entry.state, entry.context);
  }
}

interface BufferedMapRecord<MapRecord> {
  record: MapRecord;
  context: ProjectionStoreContext;
}

/**
 * Accumulates map projection records as events are fed in,
 * buffering by tenant for efficient flushing.
 */
export class MapAccumulator<MapRecord, Own extends Event> {
  private byTenant = new Map<string, BufferedMapRecord<MapRecord>[]>();
  private bufferedCount = 0;
  private _processed = 0;
  private readonly eventTypeSet: Set<string>;
  private readonly writeBatchSize: number;
  private readonly resolveRetention: ReplayRetentionResolver;
  private readonly consumes: (event: Event) => event is Event & Own;
  private readonly beforeWrite: ReplayBeforeWrite;
  private readonly deduplicationToken: string | undefined;
  private writtenChunks = 0;

  constructor(
    private readonly projection: MapProjectionDefinition<MapRecord, Own>,
    opts?: {
      writeBatchSize?: number;
      retentionResolver?: RetentionPolicyResolver;
      beforeWrite?: ReplayBeforeWrite;
      /** Names this run's records, for a caller that applies the same events again on a retry. */
      deduplicationToken?: string;
    },
  ) {
    this.deduplicationToken = opts?.deduplicationToken;
    this.eventTypeSet = new Set(projection.eventTypes);
    this.consumes = projectionConsumes<Own, Event>(projection);
    this.writeBatchSize = opts?.writeBatchSize ?? DEFAULT_WRITE_BATCH_SIZE;
    this.resolveRetention = makeRetentionResolver(opts?.retentionResolver);
    this.beforeWrite = opts?.beforeWrite ?? noFence;
  }

  get processed(): number {
    return this._processed;
  }

  apply(event: ReplayEvent): void {
    if (!this.eventTypeSet.has(event.type)) return;

    // ADR-022: events arrive already leaned (rowToEvent leans once at
    // materialization), so replayed records carry previews + event references,
    // not oversized full content, without a second lean per projection here.
    const domainEvent = toDomainEvent(event);
    if (!this.consumes(domainEvent)) return;
    const record = this.projection.map(domainEvent);
    if (record === null) return;

    // Retention is resolved (per tenant) at drain/write time, not here, so
    // `apply` stays synchronous through the `_processed` bookkeeping below.
    const context: ProjectionStoreContext = {
      aggregateId: event.aggregateId,
      tenantId: domainEvent.tenantId,
      isReplay: true,
    };

    let list = this.byTenant.get(event.tenantId);
    if (!list) {
      list = [];
      this.byTenant.set(event.tenantId, list);
    }
    list.push({ record, context });
    this.bufferedCount++;
    this._processed++;
  }

  /**
   * Drain when the buffer has reached `writeBatchSize`; a no-op (returning
   * undefined, never a promise) otherwise, so the hot loop only awaits when a
   * write is actually due.
   */
  drainIfNeeded(): Promise<void> | undefined {
    if (this.bufferedCount < this.writeBatchSize) return undefined;
    return this.drain(this.writeBatchSize);
  }

  async flush(writeBatchSize = this.writeBatchSize): Promise<void> {
    await this.drain(writeBatchSize);
  }

  /** One token per insert: two chunks under one token would keep only the first. */
  private nextChunkToken(): Pick<BulkAppendContext, "deduplicationToken"> {
    if (this.deduplicationToken === undefined) return {};
    return { deduplicationToken: `${this.deduplicationToken}:${this.writtenChunks++}` };
  }

  private async drain(writeBatchSize: number): Promise<void> {
    if (this.byTenant.size === 0) return;

    // Snapshot + reset synchronously so concurrent `apply` calls (optimized
    // replay runs aggregates with concurrency) never double-write a buffer.
    const byTenant = this.byTenant;
    this.byTenant = new Map();
    this.bufferedCount = 0;

    const store = this.projection.store;

    for (const [tenantId, entries] of byTenant) {
      // Resolve the tenant's retention once per drain (cached across drains) and
      // stamp it on the write context so replay-rebuilt rows honour the tenant's
      // policy instead of the store default — matching live dispatch.
      const retentionPolicy = await this.resolveRetention(tenantId);

      if (store.bulkAppend) {
        // One bulk write per TENANT chunk — never per aggregate. Per-aggregate
        // grouping degenerated into one awaited ClickHouse INSERT per trace
        // (~200ms each, sequential) for spanStorage-style projections and
        // dominated replay time.
        const context: BulkAppendContext = {
          tenantId: createTenantId(tenantId),
          retentionPolicy,
        };
        for (let i = 0; i < entries.length; i += writeBatchSize) {
          const chunk = entries.slice(i, i + writeBatchSize).map((e) => e.record);
          await this.beforeWrite();
          await store.bulkAppend(chunk, { ...context, ...this.nextChunkToken() });
        }
      } else {
        // Sequential fallback: pass each record's original per-event context
        // so stores that key off `context.aggregateId` get the real value.
        for (const entry of entries) {
          await this.beforeWrite();
          await store.append(entry.record, {
            ...entry.context,
            retentionPolicy,
          });
        }
      }
    }
  }
}

interface StateEntry<State> {
  /** The running projection folded from `init()` — never a loaded row. */
  latest: StoredProjection<State>;
  aggregateId: string;
  tenantId: string;
  projectionKey: string;
}

/**
 * Accumulates a Postgres operational state projection for canonical rebuild,
 * one per projection key.
 */
export class StateAccumulator<State, E extends Event = Event> {
  private entries = new Map<string, StateEntry<State>>();
  private _processed = 0;
  private readonly eventTypeSet: Set<string>;
  private readonly resolveRetention: ReplayRetentionResolver;
  private readonly consumes: (event: Event) => event is Event & E;

  constructor(
    private readonly projection: StateProjectionDefinition<State, E>,
    opts?: { retentionResolver?: RetentionPolicyResolver },
  ) {
    this.eventTypeSet = new Set(projection.eventTypes);
    this.consumes = projectionConsumes<E, Event>(projection);
    this.resolveRetention = makeRetentionResolver(opts?.retentionResolver);
  }

  get processed(): number {
    return this._processed;
  }

  apply(event: ReplayEvent): void {
    // Drop events this projection does not declare — an accumulator may be fed
    // the union of event types when it shares a load with sibling projections.
    if (this.eventTypeSet.size > 0 && !this.eventTypeSet.has(event.type)) return;

    // ADR-022: events arrive already leaned (rowToEvent), exactly as live
    // dispatch leans before its handlers, so a rebuilt row matches the
    // live-folded one.
    const domainEvent = toDomainEvent(event);
    if (!this.consumes(domainEvent)) return;
    const projectionKey = this.projection.key?.(domainEvent) ?? event.aggregateId;
    const scopedKey = tenantScopedKey(event.tenantId, projectionKey);

    const existing = this.entries.get(scopedKey);
    const next = applyStateEvent({
      projection: this.projection,
      latest: existing?.latest ?? null,
      event: domainEvent,
    });
    // `applyStateEvent` returns the same reference on a type-miss or a
    // non-advancing cursor — treat that as "nothing applied".
    if (!next || next === existing?.latest) return;

    this.entries.set(scopedKey, {
      latest: next,
      aggregateId: event.aggregateId,
      tenantId: event.tenantId,
      projectionKey,
    });
    this._processed++;
  }

  /**
   * Write one StoredProjection per accumulated key via `store.store` — the
   * direct rebuild boundary. Never calls `store.load`. Idempotent: re-running
   * a replay overwrites with the same deterministic row.
   */
  async flush(): Promise<void> {
    if (this.entries.size === 0) return;

    const store = this.projection.store;
    // Snapshot + reset so a concurrent `apply` never double-writes an entry.
    const entries = this.entries;
    this.entries = new Map();

    const retentionByTenant = new Map<string, RetentionPolicy | null>();

    for (const entry of entries.values()) {
      let retentionPolicy = retentionByTenant.get(entry.tenantId);
      if (retentionPolicy === undefined) {
        retentionPolicy = await this.resolveRetention(entry.tenantId);
        retentionByTenant.set(entry.tenantId, retentionPolicy);
      }

      const context: ProjectionStoreContext = {
        aggregateId: entry.aggregateId,
        tenantId: createTenantId(entry.tenantId),
        key: entry.projectionKey,
        occurredAtMs: entry.latest.occurredAt,
        retentionPolicy,
        isReplay: true,
      };
      await store.store(entry.latest, context);
    }
  }
}

/**
 * Replay events through fold projection in two phases: apply state in memory,
 * then store in batches.
 */
export async function replayEvents<State, E extends Event>({
  projection,
  events,
  onEvent,
  writeBatchSize = DEFAULT_WRITE_BATCH_SIZE,
}: {
  projection: FoldProjectionDefinition<State, E>;
  events: ReplayEvent[];
  onEvent?: () => void;
  writeBatchSize?: number;
}): Promise<number> {
  const accumulator = new FoldAccumulator(projection);

  for (const event of events) {
    accumulator.apply(event);
    onEvent?.();
  }

  await accumulator.flush(writeBatchSize);
  return accumulator.processed;
}
