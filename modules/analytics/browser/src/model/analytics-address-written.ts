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
  private written: { from: AnalyticsRouteReading; query: Query } | null = null;

  /** A committed render drew this address; a write made from another one has landed or lost. */
  drew(reading: AnalyticsRouteReading): void {
    this.drawn = reading;
    if (this.written && !isSameReading(this.written.from, reading)) this.written = null;
  }

  wrote({ from, query }: { from: AnalyticsRouteReading; query: Query }): void {
    this.written = { from, query };
  }

  navigated(): void {
    this.written = null;
  }

  /** The write while the drawn address is still its origin; else the drawn address. */
  now(fallback: AnalyticsRouteReading): AnalyticsRouteReading {
    const at = this.drawn ?? fallback;
    if (!this.written || !isSameReading(this.written.from, at)) return at;
    return { params: at.params, query: this.written.query };
  }
}

function isSameReading(a: AnalyticsRouteReading, b: AnalyticsRouteReading): boolean {
  return JSON.stringify([a.params, a.query]) === JSON.stringify([b.params, b.query]);
}
