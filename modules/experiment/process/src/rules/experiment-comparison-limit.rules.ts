/**
 * How much one save may compare with rows stored at another place. A small save can name one large
 * stored row many times, so its values are counted and not only the comparisons.
 * Spec: modules/experiment/specs/experiment-board-save.feature
 */
import { isFields } from "./experiment-incomplete-cells.rules.ts";
import type { ResultRow } from "./experiment-result-rows.rules.ts";

/** About a hundred values on each side of 50,000 comparisons. Past it, the save is in doubt. */
const MOST_VALUES_COMPARED = 10_000_000;

/** Whether the save may still compare a row with each of the others. */
export type ComparisonLimit = (
  comparison: Readonly<{ row: ResultRow; others: readonly ResultRow[] }>,
) => boolean;

const valuesIn = (value: unknown): number =>
  isFields(value)
    ? Object.values(value).reduce<number>((total, held) => total + valuesIn(held), 1)
    : 1;

/** The limit for one save. A row's first comparison is free: that is reading the board once. */
export function comparisonLimit(): ComparisonLimit {
  const sizes = new Map<ResultRow, number>();
  let left = MOST_VALUES_COMPARED;
  const costOf = (row: ResultRow): number => {
    const known = sizes.get(row);
    const cost = known === 0 ? valuesIn(row) : (known ?? 0);
    sizes.set(row, cost);
    return cost;
  };
  return ({ row, others }) =>
    others.every((other) => {
      left -= costOf(row) + costOf(other);
      return left >= 0;
    });
}
