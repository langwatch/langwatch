import { createLogger } from "@langwatch/observability";

import type { FeatureFlagCache, FeatureFlagRow } from "../app/feature-flag.app.ts";
import type { FeatureFlagRepository } from "../repositories/feature-flag.repository.ts";

/** A read the repository could not answer, told apart from an absent row (`null`). */
export const UNREADABLE_ROW = "unreadable" as const;

/** An operator row, `null` for an absent row, or `UNREADABLE_ROW` when the store can't be read. */
export type FeatureFlagRowRead = FeatureFlagRow | null | typeof UNREADABLE_ROW;

/**
 * One operator row as the resolver reads it, with the caching tiers behind
 * it. `null` is an absent row, which resolves to the registry default.
 */
export abstract class FeatureFlagRowStore {
  abstract findRow(key: string): Promise<FeatureFlagRowRead>;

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

type LocalEntry = { row: FeatureFlagRow | null; expiresAt: number };

/**
 * Two-tier read of one operator row: per-process map, then shared cache,
 * then the repository. A repository failure answers `UNREADABLE_ROW` (logged once), and the
 * repository rests for the local window, so a schema still upgrading is not polled per read.
 */
export class CachedFeatureFlagRowService extends FeatureFlagRowStore {
  private readonly logger = createLogger("langwatch:feature-flag-store");
  private readonly local = new Map<string, LocalEntry>();
  private unreadableUntil = 0;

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

  async findRow(key: string): Promise<FeatureFlagRowRead> {
    const now = this.now();
    const localHit = this.local.get(key);
    if (localHit) {
      if (localHit.expiresAt > now) return localHit.row;
      this.local.delete(key);
    }

    const cached = await this.cache.findSlot(key);
    if (cached !== undefined) {
      this.writeLocal(key, cached.row, now);
      return cached.row;
    }

    if (now < this.unreadableUntil) return UNREADABLE_ROW;
    try {
      const row = await this.repository.findByKey(key);
      await this.cache.set(key, { row });
      this.writeLocal(key, row, now);
      return row;
    } catch (error) {
      this.unreadableUntil = now + LOCAL_TTL_MS;
      this.logger.warn(
        { key, error: error instanceof Error ? error.message : error },
        "feature flag store read failed, resolving without the stored row",
      );
      return UNREADABLE_ROW;
    }
  }

  async invalidate(key: string): Promise<void> {
    await this.cache.delete(key);
    this.local.delete(key);
    this.unreadableUntil = 0;
  }

  private writeLocal(key: string, row: FeatureFlagRow | null, now: number): void {
    this.local.set(key, { row, expiresAt: now + LOCAL_TTL_MS });
    if (this.local.size <= LOCAL_MAX_KEYS) return;

    for (const [candidate, entry] of this.local) {
      if (entry.expiresAt <= now) this.local.delete(candidate);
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
