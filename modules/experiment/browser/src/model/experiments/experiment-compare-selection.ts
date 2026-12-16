import type { ExperimentListRow } from "./experiment-list-row.ts";

/**
 * Most experiments one comparison holds. Five columns and the label column still fit a 1024 px
 * window with names readable; a sixth would cut the names. Fewer than five would not hold a prompt
 * sweep, and the runs of five are five reads, one per experiment.
 */
export const MAX_COMPARED = 5;

export const isFull = (selected: ExperimentListRow[]): boolean => selected.length >= MAX_COMPARED;

/** The pick with the row added or removed; a sixth is refused and the five stay. */
export function toggledSelection({
  selected,
  row,
}: {
  selected: ExperimentListRow[];
  row: ExperimentListRow;
}): ExperimentListRow[] {
  if (selected.some((entry) => entry.id === row.id)) {
    return selected.filter((entry) => entry.id !== row.id);
  }
  return isFull(selected) ? selected : [...selected, row];
}

/**
 * The picks with each row replaced by the list's latest copy of it, so a pick made before an
 * experiment's first run does not stay stale. A pick the list does not show (another page, a
 * search) stays as it was.
 */
export function refreshedPicks({
  picks,
  listed,
}: {
  picks: ExperimentListRow[];
  listed: ExperimentListRow[];
}): ExperimentListRow[] {
  const latest = new Map(listed.map((row) => [row.id, row]));
  const next = picks.map((row) => latest.get(row.id) ?? row);
  return next.every((row, at) => row === picks[at]) ? picks : next;
}

/** The ids of the picks the list shows as it is loaded now, whose rows are therefore current. */
export function listedPickIds({
  picks,
  listed,
}: {
  picks: ExperimentListRow[];
  listed: ExperimentListRow[];
}): ReadonlySet<string> {
  const shown = new Set(listed.map((row) => row.id));
  return new Set(picks.filter((row) => shown.has(row.id)).map((row) => row.id));
}
