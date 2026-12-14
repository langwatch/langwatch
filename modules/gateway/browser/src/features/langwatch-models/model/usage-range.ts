import { Temporal } from "@langwatch/time";

export const USAGE_RANGES = [
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "90d", label: "Last 90 days" },
  { value: "mtd", label: "This month" },
] as const;

export type UsageRangeId = (typeof USAGE_RANGES)[number]["value"];

export const DEFAULT_USAGE_RANGE: UsageRangeId = "30d";

/** The range the address names; anything unrecognised reads as the default. */
export function usageRangeOf({ value }: { value: string | undefined }): UsageRangeId {
  return USAGE_RANGES.find((range) => range.value === value)?.value ?? DEFAULT_USAGE_RANGE;
}

const DAYS_OF_PRESET: Readonly<Record<Exclude<UsageRangeId, "mtd">, number>> = {
  "7d": 7,
  "30d": 30,
  "90d": 90,
};

/** Whole UTC days, both ends inclusive, today the last: a 7 day range is today and six before. */
export type UsageWindow = Readonly<{ fromDay: string; toDay: string }>;

export function usageWindowOf({
  range,
  nowMs,
}: {
  range: UsageRangeId;
  nowMs: number;
}): UsageWindow {
  const today = Temporal.Instant.fromEpochMilliseconds(nowMs)
    .toZonedDateTimeISO("UTC")
    .toPlainDate();
  const from =
    range === "mtd" ? today.with({ day: 1 }) : today.subtract({ days: DAYS_OF_PRESET[range] - 1 });
  return { fromDay: from.toString(), toDay: today.toString() };
}

/** Every day of a window, in order, so a day with no usage still has a place on the chart. */
export function usageDaysOf({ window }: { window: UsageWindow }): readonly string[] {
  const days: string[] = [];
  const last = Temporal.PlainDate.from(window.toDay);
  for (
    let day = Temporal.PlainDate.from(window.fromDay);
    Temporal.PlainDate.compare(day, last) <= 0;
    day = day.add({ days: 1 })
  ) {
    days.push(day.toString());
  }
  return days;
}
