import type { CioBatchCall } from "@langwatch/enterprise-nurturing-contract";
import { nowInstant } from "@langwatch/time";

import { unixSecondsOf } from "./nurturing-customer-io-timestamp.rules.ts";

/** Each identify also reaches Attio, which is rate-limited: a person's activity is sent daily. */
const ACTIVITY_WINDOW_MS = 24 * 60 * 60 * 1000;
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/**
 * In-memory cache of the last time each user was identified for activity tracking. Keyed
 * by userId, value is the timestamp of the last identify call.
 */
const lastActivitySentAt = new Map<string, number>();

/**
 * Last time the app_active event was decided for each user. Kept apart from the identify
 * cache, so the event has its own daily limit whatever becomes of the identify.
 */
const lastAppActiveSentAt = new Map<string, number>();

/**
 * Timestamp of the last sweep pass. Sweeps run at most once per SWEEP_INTERVAL_MS
 * to avoid O(n) iteration overhead on every call.
 */
let lastSweepAt = 0;

/**
 * Evicts entries older than ACTIVITY_WINDOW_MS from the debounce cache.
 * Only runs at most once per SWEEP_INTERVAL_MS to keep per-call cost constant.
 */
function sweepExpiredEntries({ now }: { now: number }): void {
  if (now - lastSweepAt < SWEEP_INTERVAL_MS) {
    return;
  }

  for (const cache of [lastActivitySentAt, lastAppActiveSentAt]) {
    for (const [cachedUserId, sentAt] of cache) {
      if (now - sentAt >= ACTIVITY_WINDOW_MS) {
        cache.delete(cachedUserId);
      }
    }
  }

  lastSweepAt = now;
}

/**
 * Decides whether a session started or renewed pushes last_active_at to Customer.io and tracks
 * app_active, the event campaign conversion goals count. Each is debounced to once per day per
 * user, on its own cache.
 */
export function fire({
  userId,
  hasOrganization = true,
}: {
  userId: string;
  /** False when onboarding incomplete; skips identify to avoid ghosts. */
  hasOrganization?: boolean;
}): CioBatchCall[] {
  if (!hasOrganization) {
    return [];
  }

  const now = nowInstant().epochMilliseconds;
  sweepExpiredEntries({ now });

  return [...identifyLastActive({ userId, now }), ...trackAppActive({ userId, now })];
}

/** The last_active_at identify, at most once per day per user. */
function identifyLastActive({ userId, now }: { userId: string; now: number }): CioBatchCall[] {
  const lastSent = lastActivitySentAt.get(userId);
  if (lastSent !== undefined && now - lastSent < ACTIVITY_WINDOW_MS) {
    return [];
  }

  lastActivitySentAt.set(userId, now);

  return [
    {
      type: "identify",
      userId,
      traits: { last_active_at: unixSecondsOf(now) },
    },
  ];
}

/** The app_active event, at most once per day per user. */
function trackAppActive({ userId, now }: { userId: string; now: number }): CioBatchCall[] {
  const lastSent = lastAppActiveSentAt.get(userId);
  if (lastSent !== undefined && now - lastSent < ACTIVITY_WINDOW_MS) {
    return [];
  }

  lastAppActiveSentAt.set(userId, now);

  return [{ type: "track", userId, event: "app_active" }];
}

/**
 * Resets the debounce cache. Only exposed for testing.
 * @internal
 */
export function resetCache(): void {
  lastActivitySentAt.clear();
  lastAppActiveSentAt.clear();
  lastSweepAt = 0;
}

/**
 * Returns a snapshot of the cache for testing.
 * @internal
 */
export function cacheSize(): number {
  return lastActivitySentAt.size;
}

/**
 * Returns the size of the app_active debounce cache for testing.
 * @internal
 */
export function appActiveCacheSize(): number {
  return lastAppActiveSentAt.size;
}
