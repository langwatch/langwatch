/**
 * How much one save may compare with rows stored at another place. A small save can name one large
 * stored row many times, so the values read are counted, every time that a pair of rows is read.
 * Spec: modules/experiment/specs/experiment-board-save.feature
 */
import type { CountValues } from "./experiment-incomplete-cells.rules.ts";
import type { ComparedRow, ResultRow } from "./experiment-result-rows.rules.ts";

/** About a hundred for each of 50,000 comparisons. Past it, the save is in doubt. */
const MOST_VALUES_READ = 5_000_000;

/** Characters counted as one value: 50 MB of long outputs takes a tenth of the limit. */
const CHARACTERS_PER_VALUE = 100;

/** How many values reading a text counts as. */
export const valuesInText = (text: string): number => Math.ceil(text.length / CHARACTERS_PER_VALUE);

/** What one save has read of the rows it compares. */
export type ComparisonLimit = Readonly<{
  /** The counter for values read to look rows up, after each row was read once for its text. */
  count: CountValues;
  /**
   * The counter for one reading of a pair. None when neither row was read before: that is reading
   * the board once.
   */
  counterFor: (pair: Pick<ComparedRow, "sent" | "stored">) => CountValues | undefined;
  isPassed: () => boolean;
}>;

/** The limit for one save. */
export function comparisonLimit(): ComparisonLimit {
  const read = new Set<ResultRow>();
  let left = MOST_VALUES_READ;
  const count: CountValues = (values) => {
    left -= values;
  };
  return {
    count,
    counterFor: ({ sent, stored }) => {
      const isFirst = !read.has(sent) && !read.has(stored);
      read.add(sent).add(stored);
      return isFirst ? undefined : count;
    },
    isPassed: () => left < 0,
  };
}
