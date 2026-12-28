import { createLogger } from "@langwatch/observability";

import type { FeatureFlagCache, FeatureFlagRow } from "../app/feature-flag.app.ts";
import type { FeatureFlagRepository } from "../repositories/feature-flag.repository.ts";

/** A read the repository could not answer, told apart from an absent row (`null`). */
export const UNREADABLE_ROW = "unreadable" as const;

/** An operator row, `null` for an absent row, or `UNREADABLE_ROW` when the store can't be read. */
export type FeatureFlagRowRead = FeatureFlagRow | null | typeof UNREADABLE_ROW;

/** `isKeptRowAccepted`: a failed read may answer the row this process last read. */
export type FeatureFlagRowQuery = Readonly<{ key: string; isKeptRowAccepted: boolean }>;

/**
 * One operator row as the resolver reads it, with the caching tiers behind
 * it. `null` is an absent row, which resolves to the registry default.
 */
export abstract class FeatureFlagRowStore {
  abstract findRow(query: FeatureFlagRowQuery): Promise<FeatureFlagRowRead>;

  /** Drops every tier's copy, so the next read sees an operator write. */
  abstract invalidate(key: string): Promise<void>;
}

/**
 * Per-process window in front of the shared cache. The trace-processing
 * subscriber resolves flags per event, so without this tier every event
 * costs a shared-cache round trip.
 */
const LOCAL_TTL_MS = 5_000;
const LOCAL_MAX_KEYS = 5_000;

/**
 * How long a failed read answers the row last read, so one short failure does not refuse what
 * reads a flag fail-closed (issue 11422). The same trust as MOVE_RECORD_TRUSTED_MS in
 * @langwatch/clickhouse-client.
 */
const LAST_READ_GRACE_MS = 5 * 60_000;

/** `readAt` is absent for a key never read; `pausedUntil` rests a key whose read failed. */
type LocalEntry = { row: FeatureFlagRow | null; readAt: number | undefined; pausedUntil: number };

/**
 * Two-tier read of one operator row: per-process map, then shared cache, then the repository.
 * A repository failure answers the kept row (if accepted and within the grace) or `UNREADABLE_ROW`,
 * logged once, and rests that key for the local window, so a schema still upgrading is not polled.
 */
export class CachedFeatureFlagRowService extends FeatureFlagRowStore {
  private readonly logger = createLogger("langwatch:feature-flag-store");
  private readonly local = new Map<string, LocalEntry>();
  /** Counts invalidations, so a read that was in flight across one keeps nothing it read. */
  private invalidations = 0;

  private constructor(
    private readonly repository: FeatureFlagRepository,
    private readonly cache: FeatureFlagCache,
    private readonly now: () => number,
  ) {
    super();
  }

  static create(options: {
    repository: FeatureFlagRepository;
    cache: FeatureFlagCache;
    now: () => number;
  }): CachedFeatureFlagRowService {
    return new CachedFeatureFlagRowService(options.repository, options.cache, options.now);
  }

  /** A read that crosses an `invalidate` keeps nothing it read, in either tier. */
  async findRow({ key, isKeptRowAccepted }: FeatureFlagRowQuery): Promise<FeatureFlagRowRead> {
    const now = this.now();
    const invalidations = this.invalidations;
    const isCurrent = () => invalidations === this.invalidations;
    const fresh = this.local.get(key);
    if (fresh?.readAt !== undefined && now - fresh.readAt < LOCAL_TTL_MS) return fresh.row;

    const cached = await this.cache.findSlot(key);
    if (cached !== undefined) {
      if (isCurrent()) this.writeLocal({ key, row: cached.row, now: this.now() });
      return cached.row;
    }

    const entry = this.local.get(key);
    if (entry && now < entry.pausedUntil) return this.keptRowOf({ entry, now, isKeptRowAccepted });
    try {
      const row = await this.repository.findByKey(key);
      const readAt = this.now();
      if (!isCurrent()) return row;
      await this.cache.set(key, { row });
      if (isCurrent()) this.writeLocal({ key, row, now: readAt });
      else await this.invalidate(key);
      return row;
    } catch (error) {
      this.logger.warn(
        { key, error },
        "feature flag store read failed, resolving without the stored row",
      );
      if (!isCurrent()) return UNREADABLE_ROW;
      const failedAt = this.now();
      const kept = this.local.get(key);
      const paused = {
        row: null,
        readAt: undefined,
        ...kept,
        pausedUntil: failedAt + LOCAL_TTL_MS,
      };
      this.remember({ key, entry: paused, now: failedAt });
      return this.keptRowOf({ entry: paused, now: failedAt, isKeptRowAccepted });
    }
  }

  async invalidate(key: string): Promise<void> {
    this.invalidations += 1;
    await this.cache.delete(key);
    this.local.delete(key);
  }

  private keptRowOf({
    entry,
    now,
    isKeptRowAccepted,
  }: {
    entry: LocalEntry;
    now: number;
    isKeptRowAccepted: boolean;
  }): FeatureFlagRowRead {
    const isKept = entry.readAt !== undefined && now - entry.readAt < LAST_READ_GRACE_MS;
    return isKeptRowAccepted && isKept ? entry.row : UNREADABLE_ROW;
  }

  private writeLocal({ key, row, now }: { key: string; row: FeatureFlagRow | null; now: number }) {
    this.remember({ key, entry: { row, readAt: now, pausedUntil: 0 }, now });
  }

  /** Re-inserts, so the map's order is the order of the last write; prunes past the bound. */
  private remember({ key, entry, now }: { key: string; entry: LocalEntry; now: number }): void {
    this.local.delete(key);
    this.local.set(key, entry);
    if (this.local.size <= LOCAL_MAX_KEYS) return;

    for (const [candidate, held] of this.local) {
      const isGraceOver = held.readAt === undefined || now - held.readAt >= LAST_READ_GRACE_MS;
      if (isGraceOver && held.pausedUntil <= now) this.local.delete(candidate);
    }
    if (this.local.size <= LOCAL_MAX_KEYS) return;

    const overflow = this.local.size - LOCAL_MAX_KEYS;
    let dropped = 0;
    for (const candidate of this.local.keys()) {
      this.local.delete(candidate);
      dropped += 1;
      if (dropped >= overflow) break;
    }
  }
}
