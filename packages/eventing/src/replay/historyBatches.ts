import { createHash } from "node:crypto";

/**
 * Different weeks one history command may write to. The shortest partition of a table is a week,
 * ClickHouse refuses an insert over 100 of them, and one item's rows may fall in two.
 */
const HISTORY_WEEKS_PER_COMMAND = 50;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The Sunday-started weeks some times fall in, counted from the epoch. */
function weeksOf(timesMs: readonly number[]): Set<number> {
  // 1970-01-01 was a Thursday, four days into its week.
  return new Set(timesMs.map((atMs) => Math.floor((Math.floor(atMs / DAY_MS) + 4) / 7)));
}

/** Whether rows at these times fit the inserts of one history command (ADR-289). */
export function fitsHistoryWeeks(timesMs: readonly number[]): boolean {
  return weeksOf(timesMs).size <= HISTORY_WEEKS_PER_COMMAND;
}

/**
 * Cuts items into the history commands that carry them, in order and none split: a command ends
 * where it would pass a bound on items, on characters or on the weeks its rows fall in (ADR-289).
 */
export function historyBatches<Item>({
  items,
  maxItems,
  maxCharacters,
  charactersOf,
  timesMsOf,
}: {
  items: readonly Item[];
  maxItems: number;
  maxCharacters: number;
  charactersOf: (item: Item) => number;
  timesMsOf: (item: Item) => readonly number[];
}): Item[][] {
  const batches: Item[][] = [];
  let batch: Item[] = [];
  let characters = 0;
  let weeks = new Set<number>();
  for (const item of items) {
    const size = charactersOf(item);
    const itemWeeks = weeksOf(timesMsOf(item));
    const isFull =
      batch.length >= maxItems ||
      characters + size > maxCharacters ||
      new Set([...weeks, ...itemWeeks]).size > HISTORY_WEEKS_PER_COMMAND;
    if (batch.length > 0 && isFull) {
      batches.push(batch);
      batch = [];
      characters = 0;
      weeks = new Set();
    }
    batch.push(item);
    characters += size;
    for (const week of itemWeeks) weeks.add(week);
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

/**
 * The lane of a history command, drawn from the first thing it brings in: a batch sent twice waits
 * for itself, and then finds its events in the log (ADR-289).
 */
export function historyLane({ firstId, lanes }: { firstId: string; lanes: number }): string {
  const digest = createHash("sha256").update(firstId, "utf8").digest();
  return `import:${digest.readUInt32BE(0) % lanes}`;
}
