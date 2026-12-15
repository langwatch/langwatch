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
