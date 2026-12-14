import { createLogger } from "@langwatch/observability";

import type { FeatureFlagCache, FeatureFlagRow } from "../app/feature-flag.app.ts";
import type { FeatureFlagRepository } from "../repositories/feature-flag.repository.ts";

/**
 * One operator row as the resolver reads it, with the caching tiers behind
 * it. `null` is an absent row, which resolves to the registry default.
 */
export abstract class FeatureFlagRowStore {
  abstract findRow(key: string): Promise<FeatureFlagRow | null>;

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
 * Two-tier read of one operator row: per-process map, then shared cache, then the repository.
 * When the repository can't be read, the last row this process read for the key answers (no row
 * if it never read one), and the repository rests for the local window, so a schema still
 * upgrading is not polled per read.
 */
export class CachedFeatureFlagRowService extends FeatureFlagRowStore {
  private readonly logger = createLogger("langwatch:feature-flag-store");
  private readonly local = new Map<string, LocalEntry>();
  /** The last row read per key, kept past the local window for reads the store can't answer. */
  private readonly lastRead = new Map<string, FeatureFlagRow>();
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

  async findRow(key: string): Promise<FeatureFlagRow | null> {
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

    if (now < this.unreadableUntil) return this.lastReadOf(key);
    try {
      const row = await this.repository.findByKey(key);
      await this.cache.set(key, { row });
      this.writeLocal(key, row, now);
      return row;
    } catch (error) {
      this.unreadableUntil = now + LOCAL_TTL_MS;
      const kept = this.lastReadOf(key);
      this.logger.warn(
        { key, keptLastRead: kept !== null, error: error instanceof Error ? error.message : error },
        kept
          ? "feature flag store read failed, using the last row read"
          : "feature flag store read failed, falling back to registry default",
      );
      return kept;
    }
  }

  async invalidate(key: string): Promise<void> {
    await this.cache.delete(key);
    this.local.delete(key);
    this.unreadableUntil = 0;
  }

  private lastReadOf(key: string): FeatureFlagRow | null {
    return this.lastRead.get(key) ?? null;
  }

  private rememberRead(key: string, row: FeatureFlagRow | null): void {
    this.lastRead.delete(key);
    if (row === null) return;
    this.lastRead.set(key, row);
    if (this.lastRead.size <= LOCAL_MAX_KEYS) return;
    const oldest = this.lastRead.keys().next();
    if (!oldest.done) this.lastRead.delete(oldest.value);
  }

  private writeLocal(key: string, row: FeatureFlagRow | null, now: number): void {
    this.rememberRead(key, row);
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
