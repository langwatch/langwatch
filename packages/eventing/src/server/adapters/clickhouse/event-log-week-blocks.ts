const DAY_MS = 86_400_000;

/**
 * Weeks one event_log insert block carries at most. ClickHouse refuses a block touching more
 * than max_partitions_per_insert_block (100) partitions; half that leaves room for a server
 * clock that is not UTC, where one of these weeks can straddle two toYearWeek partitions.
 */
export const EVENT_LOG_MAX_WEEKS_PER_BLOCK = 50;

/** One insert block: the rows of at most `weeks` weeks, each week's rows in arrival order. */
export interface EventLogWeekBlock<Row> {
  readonly weeks: number;
  readonly rows: Row[];
}

/**
 * The Sunday-start UTC week an occurred time falls in, the week toYearWeek partitions
 * event_log by; a row with no occurred time has a week of its own.
 */
export function eventLogWeekOf(occurredAt: unknown): number | null {
  if (typeof occurredAt !== "number" || !Number.isFinite(occurredAt)) return null;
  return Math.floor((Math.floor(occurredAt / DAY_MS) + 4) / 7);
}

/** Splits rows into blocks of at most `maxWeeks` weeks, keeping each week's rows together. */
export function eventLogWeekBlocks<Row extends { readonly EventOccurredAt?: unknown }>({
  rows,
  maxWeeks = EVENT_LOG_MAX_WEEKS_PER_BLOCK,
}: {
  rows: readonly Row[];
  maxWeeks?: number;
}): EventLogWeekBlock<Row>[] {
  const rowsByWeek = new Map<number | null, Row[]>();
  for (const row of rows) {
    const week = eventLogWeekOf(row.EventOccurredAt);
    const weekRows = rowsByWeek.get(week);
    if (weekRows === undefined) rowsByWeek.set(week, [row]);
    else weekRows.push(row);
  }
  const weeks = [...rowsByWeek.values()];
  const blocks: EventLogWeekBlock<Row>[] = [];
  for (let start = 0; start < weeks.length; start += maxWeeks) {
    const blockWeeks = weeks.slice(start, start + maxWeeks);
    blocks.push({ weeks: blockWeeks.length, rows: blockWeeks.flat() });
  }
  return blocks;
}
