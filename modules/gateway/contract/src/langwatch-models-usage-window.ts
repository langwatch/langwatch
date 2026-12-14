/**
 * The window of the Models Usage read: whole UTC days, both ends inclusive, so a day bucket and
 * a billing month line up. The ledger keeps 13 months, so a window never needs more than 400 days.
 */
import { Temporal } from "@langwatch/time";

export const LANGWATCH_MODELS_USAGE_MAX_DAYS = 400;

const DAY_MS = 86_400_000;

/** A window read from two `YYYY-MM-DD` texts: the half-open range it covers, or not a window. */
export type LangWatchModelsUsageWindow =
  | Readonly<{ isValid: true; fromMs: number; toMs: number; dayCount: number }>
  | Readonly<{ isValid: false }>;

const NOT_A_WINDOW: LangWatchModelsUsageWindow = { isValid: false };

const DAY_TEXT = /^\d{4}-\d{2}-\d{2}$/;

/** NaN for a text that is not a real calendar day. */
function startOfUtcDayMs(day: string): number {
  if (!DAY_TEXT.test(day)) return Number.NaN;
  try {
    return Temporal.PlainDate.from(day, { overflow: "reject" }).toZonedDateTime("UTC")
      .epochMilliseconds;
  } catch {
    return Number.NaN;
  }
}

/** Reads a window: both ends real UTC days and in order. Its length is the caller's to limit. */
export function readLangWatchModelsUsageWindow({
  fromDay,
  toDay,
}: {
  fromDay: string;
  toDay: string;
}): LangWatchModelsUsageWindow {
  const fromMs = startOfUtcDayMs(fromDay);
  const lastDayMs = startOfUtcDayMs(toDay);
  if (Number.isNaN(fromMs) || Number.isNaN(lastDayMs) || lastDayMs < fromMs) return NOT_A_WINDOW;
  return {
    isValid: true,
    fromMs,
    toMs: lastDayMs + DAY_MS,
    dayCount: Math.round((lastDayMs - fromMs) / DAY_MS) + 1,
  };
}

/** The `YYYY-MM-DD` UTC day an instant falls on. */
export function utcDayOf(epochMs: number): string {
  return Temporal.Instant.fromEpochMilliseconds(epochMs)
    .toZonedDateTimeISO("UTC")
    .toPlainDate()
    .toString();
}
