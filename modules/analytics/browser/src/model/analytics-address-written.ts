/**
 * The address a host wrote ahead of the render that draws it. The router applies a query write in
 * a transition, so for a moment the drawn reading is still the one the write was made from.
 */

import type { AnalyticsRouteReading } from "./analytics-host.ts";

type Query = Readonly<Record<string, string | undefined>>;

/**
 * One per mount, shared by every host it makes. It holds the last address a committed render drew
 * and the host's last query write, so a host from an older render (a store still awaiting the
 * server) reads where the reader is now, not where it was when the work began.
 */
export class LiveAddress {
  private drawn: AnalyticsRouteReading | null = null;
  private written: { origins: readonly AnalyticsRouteReading[]; query: Query } | null = null;

  /** A committed render drew this address: the write has landed, is still on its way, or lost. */
  drew(reading: AnalyticsRouteReading): void {
    this.drawn = reading;
    if (!this.written) return;
    const landed = isSameQuery({ left: reading.query, right: this.written.query });
    if (landed || !this.isOrigin(reading)) this.written = null;
  }

  /**
   * A write lands on the address drawn now, whichever render's host made it, and a pending write
   * it builds on is a step on its way. A write that changes nothing about that address is none.
   */
  wrote({ from, query }: { from: AnalyticsRouteReading; query: Query }): void {
    const at = this.drawn ?? from;
    if (isSameQuery({ left: at.query, right: query })) {
      this.written = null;
      return;
    }
    const pending = this.written && this.isOrigin(at) ? this.written : null;
    const steps = pending ? [...pending.origins, { params: at.params, query: pending.query }] : [];
    this.written = { origins: [from, at, ...steps], query };
  }

  navigated(): void {
    this.written = null;
  }

  /**
   * The write while the drawn address is still one of its origins; else the drawn address. A
   * child's layout effect runs before the mount's records a new render, so read it from an effect.
   */
  now(fallback: AnalyticsRouteReading): AnalyticsRouteReading {
    const at = this.drawn ?? fallback;
    if (!this.written || !this.isOrigin(at)) return at;
    return { params: at.params, query: this.written.query };
  }

  private isOrigin(reading: AnalyticsRouteReading): boolean {
    const origins = this.written?.origins ?? [];
    return origins.some((origin) => isSameReading({ left: origin, right: reading }));
  }
}

/** Keys with no value are absent ones, and key order is not part of an address. */
function isSameQuery({ left, right }: { left: Query; right: Query }): boolean {
  const entries = (query: Query) =>
    JSON.stringify(
      Object.entries(query)
        .filter(([, value]) => value !== void 0)
        .toSorted(([left], [right]) => left.localeCompare(right)),
    );
  return entries(left) === entries(right);
}

function isSameReading({
  left,
  right,
}: {
  left: AnalyticsRouteReading;
  right: AnalyticsRouteReading;
}): boolean {
  const sameParams = JSON.stringify(left.params) === JSON.stringify(right.params);
  return sameParams && isSameQuery({ left: left.query, right: right.query });
}
