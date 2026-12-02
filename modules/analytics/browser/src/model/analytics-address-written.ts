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

  /** A committed render drew this address; a write made from another one has landed or lost. */
  drew(reading: AnalyticsRouteReading): void {
    this.drawn = reading;
    if (this.written && !this.isOrigin(reading)) this.written = null;
  }

  /**
   * A write counts against the host's own reading and the one drawn last: a host an older render
   * made writes onto the address drawn now, and one a newer render made may write before the
   * mount's layout effect records that render as drawn.
   */
  wrote({ from, query }: { from: AnalyticsRouteReading; query: Query }): void {
    this.written = { origins: this.drawn ? [from, this.drawn] : [from], query };
  }

  navigated(): void {
    this.written = null;
  }

  /** The write while the drawn address is still one of its origins; else the drawn address. */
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

function isSameReading({
  left,
  right,
}: {
  left: AnalyticsRouteReading;
  right: AnalyticsRouteReading;
}): boolean {
  return JSON.stringify([left.params, left.query]) === JSON.stringify([right.params, right.query]);
}
