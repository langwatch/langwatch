/**
 * A board's period from the address's `range`, `grain`, `from` and `to`, else the member's last
 * preset (AC19h), and the header control's writes. One reading per board, so every widget updates
 * together (AC13). Live rolls; a preset re-ends on refresh (AC19e).
 */

import { useUiAnalytics } from "@langwatch/browser-host/analytics";
import { onUiStorageReaderChange, readerUiStorage } from "@langwatch/browser-host/storage";
import { nowInstant } from "@langwatch/time";
import { useState, useSyncExternalStore } from "react";

import { useAnalyticsHost } from "../../../model/analytics-host.ts";
import {
  type BoardCustomWindow,
  boardCustomQuery,
  boardGrainFits,
  type BoardPeriod,
  boardPeriodBounds,
  boardPeriodGranularity,
  type BoardPeriodGrain,
  type BoardPeriodPreset,
  type BoardRangeReading,
  boardRangeSpanMs,
  boardRefreshApplies,
  boardWindowEnd,
  isBoardPeriodPreset,
  parseBoardPeriodGrain,
  parseBoardRange,
} from "../model/board-period.ts";
import { periodChanged } from "../model/dashboard-usage-events.ts";

/** Kept for the signed-in reader only; a custom window is never kept, as it goes stale. */
const REMEMBERED_RANGE_KEY = "langwatch.dashboard.range";

// Read once per reader and kept while a board is mounted, so another tab's save waits for a reload.
let remembered: { value: string | null } | undefined;
const rememberedListeners = new Set<() => void>();

function rememberedRange(): string | null {
  remembered ??= { value: readerUiStorage.getItem(REMEMBERED_RANGE_KEY) };
  return remembered.value;
}

function subscribeRemembered(listener: () => void): () => void {
  rememberedListeners.add(listener);
  const stopReader = onUiStorageReaderChange(() => {
    remembered = void 0;
    listener();
  });
  return () => {
    stopReader();
    rememberedListeners.delete(listener);
    if (rememberedListeners.size === 0) remembered = void 0;
  };
}

function rememberRange(next: BoardRangeReading): void {
  if (next.custom) return;
  readerUiStorage.setItem(REMEMBERED_RANGE_KEY, next.range);
  remembered = { value: next.range };
  for (const listener of rememberedListeners) listener();
}

/** The address is written either way; only a new period is an event. */
function isNewPeriod({
  next,
  reading,
  resets,
}: {
  next: BoardRangeReading;
  reading: BoardRangeReading;
  resets: boolean;
}): boolean {
  return next.range !== reading.range || next.custom !== void 0 || resets;
}

/** The address's range and grain, and the writes the header control makes. */
export function useBoardRange() {
  const host = useAnalyticsHost();
  const analytics = useUiAnalytics();
  const query = host.route().query;
  // A hook rather than a plain read, so a change of signed-in member is read without a remount.
  const remembered = useSyncExternalStore(subscribeRemembered, rememberedRange);
  const reading = parseBoardRange({
    range: query.range,
    from: query.from,
    to: query.to,
    fallback: isBoardPeriodPreset(remembered) ? remembered : void 0,
  });
  const grain = parseBoardPeriodGrain(query.grain);

  /** Writes a new range; Live and a range the grain cannot carry go back to auto (AC19b, AC19c). */
  const writeRange = (next: BoardRangeReading) => {
    // The grain a write since the last render set is the one this range has to carry.
    const { from: _from, to: _to, ...rest } = host.addressNow().query;
    const grainNow = parseBoardPeriodGrain(rest.grain);
    const resets =
      grainNow !== "auto" &&
      (next.range === "live" ||
        !boardGrainFits({ spanMs: boardRangeSpanMs(next), grain: grainNow }));
    host.setQuery({
      ...rest,
      range: next.range,
      ...(next.custom ? boardCustomQuery(next.custom) : {}),
      ...(resets ? { grain: "auto" } : {}),
    });
    rememberRange(next);
    if (isNewPeriod({ next, reading, resets })) {
      analytics.track(periodChanged({ range: next.range, grain: resets ? "auto" : grainNow }));
    }
  };

  return {
    reading,
    range: reading.range,
    custom: reading.custom,
    grain,
    /** Whether a refresh can bring anything new: not once a custom range has ended (AC19f). */
    refreshApplies: boardRefreshApplies({
      custom: reading.custom,
      now: nowInstant().epochMilliseconds,
    }),
    setRange: (range: BoardPeriodPreset) => writeRange({ range }),
    setCustom: (custom: BoardCustomWindow) => writeRange({ range: "custom", custom }),
    setGrain: (next: BoardPeriodGrain) => {
      host.setQuery({ ...host.addressNow().query, grain: next });
      if (next !== grain) analytics.track(periodChanged({ range: reading.range, grain: next }));
    },
  };
}

/** `refreshedAt` is the board's auto-refresh clock; each move re-ends a preset range at now. */
export function useBoardPeriod({ refreshedAt }: { refreshedAt?: number } = {}) {
  const board = useBoardRange();
  const { reading, range, grain } = board;

  // When the range was picked, so a range change ends at now and a render does not.
  const [picked, setPicked] = useState(() => ({ range, at: nowInstant().epochMilliseconds }));
  if (picked.range !== range) setPicked({ range, at: nowInstant().epochMilliseconds });
  const { periodStart, periodEnd } =
    reading.range === "custom"
      ? { periodStart: reading.custom.from, periodEnd: reading.custom.to }
      : boardPeriodBounds({
          range: reading.range,
          now: boardWindowEnd({
            range: reading.range,
            now: nowInstant().epochMilliseconds,
            pickedAt: picked.at,
            refreshedAt,
          }),
        });
  const period: BoardPeriod = {
    periodStart,
    periodEnd,
    granularitySeconds: boardPeriodGranularity({ grain, periodStart, periodEnd }),
  };

  return { ...board, period };
}
