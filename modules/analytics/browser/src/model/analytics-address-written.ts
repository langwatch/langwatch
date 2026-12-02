/**
 * The address a host wrote ahead of the render that draws it. The router applies a query write in
 * a transition, so for a moment the drawn reading is still the one the write was made from.
 */

import type { AnalyticsRouteReading } from "./analytics-host.ts";

/** The last query a host wrote, and the reading it was written from. */
export type WrittenQuery = {
  from: AnalyticsRouteReading;
  query: Readonly<Record<string, string | undefined>>;
};

/** One per mount, shared by every host it makes, so a host from an older render sees the write. */
export type WrittenQueryCell = { last: WrittenQuery | null };

/** The write while the drawn reading is still the one it was made from; else the drawn reading. */
export function addressNow({
  reading,
  written,
}: {
  reading: AnalyticsRouteReading;
  written: WrittenQuery | null;
}): AnalyticsRouteReading {
  if (!written || !isSameReading(written.from, reading)) return reading;
  return { params: reading.params, query: written.query };
}

function isSameReading(a: AnalyticsRouteReading, b: AnalyticsRouteReading): boolean {
  return JSON.stringify([a.params, a.query]) === JSON.stringify([b.params, b.query]);
}
