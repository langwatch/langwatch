import { nowEpochMs } from "@langwatch/time";

import { isAtOrBeforeCutoff } from "./replayConstants.ts";
import { type CutoffInfo, type ReplayEvent, maxEventPosition } from "./replayEventSource.ts";
import { aggregateKey } from "./replayMarkers.ts";

/** One page of an aggregate's events after `cursor`, up to `maxCutoff`, in event order. */
export type LoadAggregatePage = (input: {
  maxCutoff: CutoffInfo;
  cursor: CutoffInfo | undefined;
}) => Promise<ReplayEvent[]>;

/** What one applied page held and cost: numbers only, so a log of it names nothing. */
export interface AppliedPage {
  page: number;
  events: number;
  ms: number;
  totalEvents: number;
}

/** Whether replay applies an event at its aggregate's cutoff: none, or at or before it. */
export function isWithinCutoff({
  timestamp,
  eventId,
  cutoff,
}: {
  timestamp: number | string;
  eventId: string;
  cutoff: CutoffInfo | undefined;
}): boolean {
  if (!cutoff) return true;
  // A UInt64 arrives from ClickHouse as a JSON string.
  return isAtOrBeforeCutoff({
    eventTimestamp: Number(timestamp),
    eventId,
    cutoffTimestamp: cutoff.timestamp,
    cutoffEventId: cutoff.eventId,
  });
}

/**
 * The page loop both replay readers share: pages behind an `(EventTimestamp, EventId)` cursor up to
 * the latest of `cutoffs` (keyed by `aggregateKey`), each event past its own aggregate's cutoff
 * skipped, as the bulk read skips it. Spec: specs/upgrade/projection-replay-step.feature.
 */
export async function applyAggregatePages({
  cutoffs,
  loadPage,
  onEvent,
  onPage,
}: {
  cutoffs: ReadonlyMap<string, CutoffInfo>;
  loadPage: LoadAggregatePage;
  onEvent: (event: ReplayEvent) => void | Promise<void>;
  onPage?: (page: AppliedPage) => void;
}): Promise<number> {
  const maxCutoff = maxEventPosition(cutoffs.values());
  let cursor: CutoffInfo | undefined;
  let applied = 0;
  for (let page = 1; ; page++) {
    const pageStart = nowEpochMs();
    const events = await loadPage({ maxCutoff, cursor });
    const last = events.at(-1);
    if (!last) return applied;
    for (const event of events) {
      const cutoff = cutoffs.get(aggregateKey(event));
      if (!isWithinCutoff({ timestamp: event.timestamp, eventId: event.id, cutoff })) continue;
      const maybePromise = onEvent(event);
      if (maybePromise instanceof Promise) await maybePromise;
      applied++;
    }
    cursor = { timestamp: last.timestamp, eventId: last.id };
    onPage?.({ page, events: events.length, ms: nowEpochMs() - pageStart, totalEvents: applied });
  }
}
