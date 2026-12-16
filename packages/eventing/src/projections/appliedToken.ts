import type { Event } from "../domain/types.ts";
import { compareOrdinal } from "../utils/compareOrdinal.ts";
import { MAX_APPLIED_EVENT_IDS } from "./foldCache/foldCacheEntry.ts";

/**
 * An event's applied-set token: its idempotency key, else its id. A history read keeps the first
 * row per key, so a set of ids could hold one no history read returns, and every re-fold would
 * report an incomplete history forever. Older sets hold ids; `appliedTokensOf` matches both.
 */
export function appliedTokenOf(event: Event): string {
  return event.idempotencyKey || event.id;
}

/** An applied event's token and arrival, all the applied set's tail needs to keep of it. */
export type AppliedArrival = Pick<Event, "createdAt" | "id"> & { token: string };

/** The tail with the event added, trimmed to the newest once it holds twice what is stored. */
export function withAppliedArrival(tail: AppliedArrival[], event: Event): AppliedArrival[] {
  tail.push({ createdAt: event.createdAt, id: event.id, token: appliedTokenOf(event) });
  return tail.length > 2 * MAX_APPLIED_EVENT_IDS ? newestApplied(tail) : tail;
}

/** The newest MAX_APPLIED_EVENT_IDS events by arrival, oldest first, as the applied set holds. */
export function newestApplied(applied: readonly AppliedArrival[]): AppliedArrival[] {
  return applied
    .toSorted((a, b) => a.createdAt - b.createdAt || compareOrdinal(a.id, b.id))
    .slice(-MAX_APPLIED_EVENT_IDS);
}
