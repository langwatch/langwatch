import { performance } from "node:perf_hooks";

import { createLogger } from "@langwatch/observability";
import { nowEpochMs } from "@langwatch/time";
import type { Cluster, Redis } from "ioredis";

import {
  incrementEsFoldCacheRedisError,
  incrementEsFoldCacheTotal,
  incrementEsFoldDedupUnavailable,
  observeEsFoldCacheEntryBytes,
  observeEsFoldCacheGetDuration,
  observeEsFoldCacheStoreDuration,
} from "../metrics.ts";
import { ConfigurationError, FoldCacheWriteRefusedError } from "../services/errorHandling.ts";
import { decodeFoldCacheEntry, encodeFoldCacheEntry } from "./foldCache/foldCacheEntry.ts";
import { foldCacheKey } from "./foldCache/foldCacheRead.ts";
import {
  clearStaleFoldCacheEntry,
  markFoldCacheEntryStale,
} from "./foldCache/foldCacheStaleEntries.ts";
import type { FoldProjectionStore, FoldStateRead } from "./foldProjection.types.ts";
import type {
  ErasedStateContext,
  FoldCacheRead,
  ProjectionStoreContext,
} from "./projectionStoreContext.ts";

const logger = createLogger("langwatch:event-sourcing:redis-cached-fold-store");

export interface RedisCachedFoldStoreOptions<State = unknown> {
  keyPrefix: string;
  ttlSeconds?: number;
  /**
   * Reads the state's own version, recorded on the entry. Defaults to the
   * `UpdatedAt` field, which `AbstractFoldProjection` maintains as strictly
   * increasing per apply.
   */
  updatedAtOf?: (state: State) => number;
}

/**
 * Fold cache TTL is a correctness invariant: must stay >= max cross-replica
 * replication lag (5 min). Ensures settled reads for read-your-write
 * consistency.
 */
const FOLD_CACHE_REPLICATION_LAG_SECONDS = 300;
const DEFAULT_FOLD_CACHE_TTL_SECONDS = FOLD_CACHE_REPLICATION_LAG_SECONDS;
const MIN_FOLD_CACHE_TTL_SECONDS = FOLD_CACHE_REPLICATION_LAG_SECONDS;

/**
 * How long an entry is kept for a batch that runs again after Redis refused its newer state: longer
 * than the longest retry wait (10 min). A paused lane, a blocked group or a dead letter can wait
 * longer. The entry is then gone, and a row that lists no events counts the batch twice.
 */
const REFUSED_WRITE_ENTRY_TTL_SECONDS = 3_600;

/** An entry with less time left than this may expire before its batch has run again. */
const REFUSED_WRITE_MIN_ENTRY_LIFE_MS = 90_000;

/** What PTTL answers for a key without an expiry. */
const ENTRY_NEVER_EXPIRES = -1;

/**
 * The TTL is resolved on every construction (and thus potentially every fold
 * step), so a below-floor override would log per call. Warn once per process
 * instead — the misconfiguration is static, one loud line is enough.
 */
let ttlFloorClampWarned = false;

/**
 * Resolves the process-injected cache TTL, clamped up to the replication-lag
 * floor so an override can never silently drop below the correctness invariant.
 */
function resolveFoldCacheTtlSeconds(configuredSeconds: number | undefined): number {
  const configured = configuredSeconds ?? DEFAULT_FOLD_CACHE_TTL_SECONDS;
  if (!Number.isFinite(configured)) {
    return DEFAULT_FOLD_CACHE_TTL_SECONDS;
  }

  if (configured < MIN_FOLD_CACHE_TTL_SECONDS) {
    if (!ttlFloorClampWarned) {
      ttlFloorClampWarned = true;
      logger.warn(
        {
          configuredSeconds: configured,
          floorSeconds: MIN_FOLD_CACHE_TTL_SECONDS,
        },
        "Configured fold cache TTL is below the replication-lag floor — clamping up; a TTL under the floor breaks the fold cache's read-your-write consistency guarantee (ADR-066)",
      );
    }
    return MIN_FOLD_CACHE_TTL_SECONDS;
  }
  return configured;
}

function readUpdatedAt<State>(state: State): number {
  const value = (state as { UpdatedAt?: unknown })?.UpdatedAt;
  return typeof value === "number" ? value : nowEpochMs();
}

/**
 * Redis write-through cache wrapper: get() tries cache first; store() durable
 * first. Entry carries applied event ids for dedup. Cache is fast tier; if
 * inner implements getWithApplied, set is persisted durably.
 */
export class RedisCachedFoldStore<State> implements FoldProjectionStore<State> {
  private readonly keyPrefix: string;
  private readonly ttlSeconds: number;
  private readonly updatedAtOf: (state: State) => number;

  constructor(
    private readonly inner: FoldProjectionStore<State>,
    private readonly redis: Redis | Cluster,
    options: RedisCachedFoldStoreOptions<State>,
  ) {
    this.keyPrefix = options.keyPrefix;
    this.ttlSeconds = resolveFoldCacheTtlSeconds(options.ttlSeconds);
    this.updatedAtOf = options.updatedAtOf ?? readUpdatedAt;
  }

  /**
   * The durable store a replay writes directly (§9): drop the entry, write the row, cache it with
   * its applied set; any step that fails fails the write, never leaving the old entry. Safe while
   * replay markers hold the aggregate's live folds back, so a key names one aggregate.
   */
  replayTier(): FoldProjectionStore<State> {
    const inner = this.inner;
    const storeBatch = inner.storeBatch;
    return {
      get: (aggregateId, context) => inner.get(aggregateId, context),
      ...(inner.getWithApplied ? { getWithApplied: inner.getWithApplied.bind(inner) } : {}),
      store: async (state, context) => {
        await this.evict([context]);
        const persisted = (await inner.store(state, context)) ?? state;
        await this.refill([{ state: persisted, context }]);
        return persisted;
      },
      evict: (contexts) => this.evict(contexts),
      ...(storeBatch
        ? {
            storeBatch: async (entries) => {
              await this.evict(entries.map(({ context }) => context));
              await storeBatch.call(inner, entries);
              await this.refill(entries);
            },
          }
        : {}),
    };
  }

  async get(aggregateId: string, context: ProjectionStoreContext): Promise<FoldStateRead<State>> {
    const { state } = await this.getWithApplied(aggregateId, context);
    return state === null ? { kind: "empty" } : { kind: "folded", state };
  }

  /**
   * The state together with the ids already folded into it. A cache hit serves
   * both; a miss falls through to the durable store, which carries the
   * applied-set too when it implements `getWithApplied`.
   */
  async getWithApplied(
    aggregateId: string,
    context: ProjectionStoreContext,
  ): Promise<{
    state: State | null;
    appliedEventIds: string[];
    /**
     * Forwarded verbatim from the durable tier. DECLARED, not incidental: every
     * ADR-066 adopter depends on this field reaching the executor, and leaving
     * it undeclared would silently disable that on a routine field refactor.
     */
    miss?: "absent" | "undecodable";
    cacheRead?: FoldCacheRead;
  }> {
    // The executor's read-window fallback re-reads moments after its windowed
    // attempt already consulted the cache — a second Redis read is a
    // guaranteed miss, so the retry goes straight to the durable tier without
    // re-counting dedup-unavailable (the windowed attempt already did).
    if (context.bypassReadCache) {
      return this.readDurable(aggregateId, context);
    }

    const cached = await this.readCached(aggregateId, context);
    const isRetry = (context.deliveryAttempt ?? 1) > 1;

    if (cached.hit) {
      if (isRetry && cached.legacy) {
        incrementEsFoldDedupUnavailable(this.keyPrefix, "legacy_entry");
      }
      return {
        state: cached.state,
        appliedEventIds: cached.appliedEventIds,
        cacheRead: "hit",
      };
    }

    // A retry with no applied-set is the moment a batch gets re-applied on top
    // of state that already holds it. A durable store that persists the set
    // next to its row can still answer, though — so only count dedup as
    // unavailable when even that came back empty. Named by reason so an incident
    // can tell a cold cache from a Redis fault from a corrupt entry.
    const durable = await this.readDurable(aggregateId, context);
    if (isRetry && durable.appliedEventIds.length === 0) {
      incrementEsFoldDedupUnavailable(this.keyPrefix, cached.reason);
    }

    return cached.reason === "read_error" ? { ...durable, cacheRead: "failed" } : durable;
  }

  private async readCached(
    aggregateId: string,
    context: ProjectionStoreContext,
  ): Promise<
    | { hit: true; state: State; appliedEventIds: string[]; legacy: boolean }
    | { hit: false; reason: "cache_miss" | "read_error" | "unreadable" }
  > {
    const key = this.redisKey(aggregateId, context);
    const startedAt = performance.now();

    let raw: string | null;
    try {
      raw = await this.redis.get(key);
    } catch (error) {
      incrementEsFoldCacheRedisError(this.keyPrefix, "get");
      incrementEsFoldCacheTotal(this.keyPrefix, "fallback_error");
      logger.warn(
        {
          aggregateId,
          tenantId: String(context.tenantId),
          error,
        },
        "Fold cache read failed — falling through to the durable store",
      );
      return { hit: false, reason: "read_error" };
    }

    if (raw === null) {
      incrementEsFoldCacheTotal(this.keyPrefix, "miss");
      return { hit: false, reason: "cache_miss" };
    }

    incrementEsFoldCacheTotal(this.keyPrefix, "hit");
    observeEsFoldCacheGetDuration(this.keyPrefix, "redis", performance.now() - startedAt);

    let decoded: ReturnType<typeof decodeFoldCacheEntry<State>>;
    try {
      decoded = decodeFoldCacheEntry<State>(raw);
    } catch (error) {
      // An unreadable entry is not a reason to fail the fold: the durable store
      // still holds the state. Treated as a miss so the read falls through —
      // but counted, because it also loses the applied-set, and a redelivery
      // against a lost set double-counts.
      incrementEsFoldCacheRedisError(this.keyPrefix, "get");
      incrementEsFoldCacheTotal(this.keyPrefix, "fallback_error");
      logger.error(
        {
          aggregateId,
          tenantId: String(context.tenantId),
          error,
        },
        "Fold cache entry was unreadable — falling through to the durable store, dedup unavailable for this read",
      );
      return { hit: false, reason: "unreadable" };
    }

    return {
      hit: true,
      state: decoded.state,
      appliedEventIds: decoded.appliedEventIds,
      // Written before the applied-set existed: readable, but carries no record
      // of what was applied.
      legacy: decoded.updatedAt === null,
    };
  }

  /**
   * The durable read behind a cache miss. A store that persists the
   * applied-event-id set (`getWithApplied`) lets a cold-cache retry still
   * recognise a committed batch; otherwise dedup falls back to blind re-apply.
   */
  private async readDurable(
    aggregateId: string,
    context: ProjectionStoreContext,
  ): Promise<{
    state: State | null;
    appliedEventIds: string[];
    miss?: "absent" | "undecodable";
  }> {
    const startedAt = performance.now();
    const result = this.inner.getWithApplied
      ? await this.inner.getWithApplied(aggregateId, context)
      : await this.readInnerState(aggregateId, context);
    observeEsFoldCacheGetDuration(this.keyPrefix, "clickhouse", performance.now() - startedAt);
    return result;
  }

  private async readInnerState(
    aggregateId: string,
    context: ProjectionStoreContext,
  ): Promise<{ state: State | null; appliedEventIds: string[] }> {
    const read = await this.inner.get(aggregateId, context);
    return { state: read.kind === "folded" ? read.state : null, appliedEventIds: [] };
  }

  async store(state: State, context: ProjectionStoreContext): Promise<State> {
    const aggregateId = context.key ?? context.aggregateId;
    const startedAt = performance.now();

    const persisted = (await this.inner.store(state, context)) ?? state;
    await this.cache(persisted, aggregateId, context);

    observeEsFoldCacheStoreDuration(this.keyPrefix, performance.now() - startedAt);
    return persisted;
  }

  /**
   * Deletes the durable row, then the cached entry, so no later fold reads the deleted state back;
   * a store whose durable tier cannot delete refuses by name. A cache eviction failure throws.
   */
  async delete(aggregateId: string, context: ErasedStateContext): Promise<void> {
    if (!this.inner.delete) {
      throw new ConfigurationError(
        "RedisCachedFoldStore.delete",
        `The durable store behind fold cache "${this.keyPrefix}" cannot delete a folded state.`,
      );
    }
    await this.inner.delete(aggregateId, context);
    await this.redis.del(this.redisKey(context.key ?? aggregateId, context));
  }

  /**
   * A refused cache write is counted. It fails the job when the older entry is still there, since
   * the next batch would continue from it. Else the next read falls through to the durable row, and
   * a state its store writes no row for is lost (ADR-066, "Refused cache writes").
   */
  private async cache(
    state: State,
    aggregateId: string,
    context: ProjectionStoreContext,
  ): Promise<void> {
    const key = this.redisKey(aggregateId, context);

    try {
      await this.redis.set(key, this.entryOf(state, context), "EX", this.ttlSeconds);
      clearStaleFoldCacheEntry({ redis: this.redis, key });
    } catch (error) {
      incrementEsFoldCacheRedisError(this.keyPrefix, "set");
      logger.warn({ aggregateId, error }, "Fold cache write failed after the durable write");
      const isOlderKept = await this.keepOlderEntry(key, context);
      markFoldCacheEntryStale({
        redis: this.redis,
        key,
        ttlSeconds: isOlderKept
          ? Math.max(this.ttlSeconds, REFUSED_WRITE_ENTRY_TTL_SECONDS)
          : this.ttlSeconds,
      });
      if (!isOlderKept) return;
      throw new FoldCacheWriteRefusedError({
        keyPrefix: this.keyPrefix,
        aggregateId,
        cause: error,
      });
    }
  }

  /**
   * Whether an older entry is there for a queued batch to run again from; keeps it that long. An
   * entry that is gone is no base to run again from. Redis allows EXPIRE when it is full.
   */
  private async keepOlderEntry(key: string, context: ProjectionStoreContext): Promise<boolean> {
    if (context.foldCacheRead === undefined || context.deliveryAttempt === undefined) return false;
    try {
      const kept = await this.redis.expire(
        key,
        Math.max(this.ttlSeconds, REFUSED_WRITE_ENTRY_TTL_SECONDS),
      );
      return kept === 1;
    } catch {
      incrementEsFoldCacheRedisError(this.keyPrefix, "expire");
      return context.foldCacheRead === "hit" && (await this.outlivesNextRun(key));
    }
  }

  /**
   * Whether an entry Redis refused to keep longer still lives when its batch runs again. One that
   * would expire first is waited out, so the batch is not run again on a row that holds it.
   */
  private async outlivesNextRun(key: string): Promise<boolean> {
    let lifeMs: number;
    try {
      lifeMs = await this.redis.pttl(key);
    } catch {
      return true;
    }
    if (lifeMs === ENTRY_NEVER_EXPIRES || lifeMs >= REFUSED_WRITE_MIN_ENTRY_LIFE_MS) return true;
    if (lifeMs > 0) await new Promise((resolve) => setTimeout(resolve, lifeMs));
    return false;
  }

  /** Drops each aggregate's entry, and throws when one could not be dropped. */
  async evict(contexts: readonly ProjectionStoreContext[]): Promise<void> {
    const keys = contexts.map((context) =>
      this.redisKey(context.key ?? context.aggregateId, context),
    );
    const results = await Promise.allSettled(
      keys.map(async (key) => {
        await this.redis.del(key);
        clearStaleFoldCacheEntry({ redis: this.redis, key });
      }),
    );
    const failure = results.find((result) => result.status === "rejected");
    if (failure === undefined) return;
    incrementEsFoldCacheRedisError(this.keyPrefix, "del");
    throw new Error(
      `Fold cache entries could not be dropped (${keys.length}): ${String(failure.reason)}`,
    );
  }

  /**
   * Caches each replayed aggregate's rebuilt row; one it cannot write fails the replay write. One
   * whose writer asked for no copy stays out.
   */
  private async refill(
    entries: readonly { state: State; context: ProjectionStoreContext }[],
  ): Promise<void> {
    const copied = entries.filter(({ context }) => !context.leavesNoCopy);
    try {
      // One SET per key: a cluster refuses a multi-key write whose keys span slots. NX keeps
      // a live fold that cached its row while this write stalled past the lease (never ours).
      const results = await Promise.allSettled(
        copied.map(({ state, context }) =>
          this.redis.set(
            this.redisKey(context.key ?? context.aggregateId, context),
            this.entryOf(state, context),
            "EX",
            this.ttlSeconds,
            "NX",
          ),
        ),
      );
      const failure = results.find((result) => result.status === "rejected");
      if (failure) throw failure.reason;
    } catch (error) {
      incrementEsFoldCacheRedisError(this.keyPrefix, "set");
      throw new Error(
        `Fold cache entries could not be written after a replay write (${entries.length}): ${String(error)}`,
      );
    }
  }

  /** The cached entry: the state with the applied set the executor stamped on the context. */
  private entryOf(state: State, context: ProjectionStoreContext): string {
    const payload = encodeFoldCacheEntry({
      state,
      updatedAt: this.updatedAtOf(state),
      appliedEventIds: context.appliedEventIds ?? [],
    });
    observeEsFoldCacheEntryBytes(this.keyPrefix, Buffer.byteLength(payload));
    return payload;
  }

  private redisKey(aggregateId: string, context: ProjectionStoreContext): string {
    return foldCacheKey({
      keyPrefix: this.keyPrefix,
      tenantId: String(context.tenantId),
      aggregateId,
    });
  }
}
