/**
 * A board's results row by row: one column's output, metadata, error and verdicts together.
 * Spec: modules/experiment/specs/experiment-board-save.feature
 */
import type {
  PersistedEvaluationsV3State,
  PersistedResults,
  TargetRowMetadata,
} from "@langwatch/experiment-contract";

import {
  type CountValues,
  isCellCopy,
  isMetadataCopy,
  isPresent,
  lacksText,
  PLACEHOLDER_TEXT,
} from "./experiment-incomplete-cells.rules.ts";

/** What one column holds for one row, its verdicts by evaluator. */
export type ResultRow = Readonly<{
  output: unknown;
  metadata: TargetRowMetadata | null | undefined;
  error: string | null | undefined;
  /**
   * Only those its evaluators have a place for in this row. No object: one with a number as a name
   * takes room for every number below it, in each row.
   */
  verdicts: ReadonlyMap<string, unknown>;
  /** Every evaluator the column holds. One without a verdict here has an empty cell. */
  evaluators: ReadonlySet<string>;
}>;

/** A row as it was sent, beside a stored one. Its output may be a verdict itself. */
export type ComparedRow = Readonly<{
  sent: ResultRow;
  stored: ResultRow;
  isVerdict: boolean;
  /** Told of every value read. Left out where a row is read once only. */
  count?: CountValues;
}>;

/** The output, the metadata and the error: what a comparison reads in any row. */
const CELLS_IN_ROW = 3;

export const NO_VERDICTS: Pick<ResultRow, "verdicts" | "evaluators"> = {
  verdicts: new Map(),
  evaluators: new Set(),
};

export const EMPTY_ROW: ResultRow = { output: null, metadata: null, error: null, ...NO_VERDICTS };

export const isEmptyRow = ({ output, metadata, error, verdicts }: ResultRow): boolean =>
  !isPresent(output) &&
  !isPresent(metadata) &&
  !isPresent(error) &&
  ![...verdicts.values()].some(isPresent);

/** Columns known to hold no verdicts. Any other may, one the board no longer has included. */
export function plainColumns(
  boards: readonly (PersistedEvaluationsV3State | null | undefined)[],
): ReadonlySet<string> {
  const columns = boards.flatMap((board) => {
    // A stored state may predate columns altogether.
    const targets = board?.targets;
    return Array.isArray(targets) ? targets : [];
  });
  const verdicts = new Set(columns.filter(({ type }) => type === "evaluator").map(({ id }) => id));
  return new Set(columns.map(({ id }) => id).filter((id) => !verdicts.has(id)));
}

const longest = (lengths: Iterable<number>): number => {
  let most = 0;
  for (const length of lengths) most = Math.max(most, length);
  return most;
};

/**
 * Every column that holds results, by its id. A stored board may lack whole groups. Only the
 * verdicts that were sent take a place: a save can name as many evaluators as it has rows.
 */
export function rowsByColumn({
  targetOutputs = {},
  targetMetadata = {},
  errors = {},
  evaluatorResults = {},
}: Partial<PersistedResults>): Map<string, ResultRow[]> {
  const ids = new Set(
    [targetOutputs, targetMetadata, errors, evaluatorResults].flatMap((held) => Object.keys(held)),
  );
  return new Map(
    [...ids].map((id) => {
      const judged = Object.entries(evaluatorResults[id] ?? {});
      const evaluators = new Set(judged.map(([name]) => name));
      const lists = [targetOutputs[id], targetMetadata[id], errors[id]];
      const length = longest(
        [...lists, ...judged.map(([, list]) => list)].map((list) => list?.length ?? 0),
      );
      const verdicts: Map<string, unknown>[] = [];
      for (const [name, list] of judged) {
        for (const [index, verdict] of list.entries()) {
          const inRow = verdicts[index] ?? new Map<string, unknown>();
          inRow.set(name, verdict);
          verdicts[index] = inRow;
        }
      }
      const rows = Array.from({ length }, (_none, index) => ({
        output: targetOutputs[id]?.[index],
        metadata: targetMetadata[id]?.[index],
        error: errors[id]?.[index],
        verdicts: verdicts[index] ?? NO_VERDICTS.verdicts,
        evaluators,
      }));
      return [id, rows] as const;
    }),
  );
}

/** Every list sent, and each one that a whole row's cells need. */
function withLists<Cell>({
  lists,
  names,
  cellsOf,
}: {
  lists: Readonly<Record<string, readonly unknown[]>>;
  names: Iterable<string>;
  cellsOf: (list: { name: string; length: number }) => Cell[];
}): Record<string, Cell[]> {
  return Object.fromEntries(
    [...new Set([...Object.keys(lists), ...names])]
      .map((name) => [name, cellsOf({ name, length: lists[name]?.length ?? 0 })] as const)
      .filter(([name, cells]) => Object.hasOwn(lists, name) || cells.length > 0),
  );
}

/** Puts one row's verdicts in the lists. Only a whole row makes a list longer than it was. */
function placeVerdicts({
  lists,
  lengths,
  index,
  verdicts,
  isWhole,
}: {
  lists: Map<string, unknown[]>;
  lengths: ReadonlyMap<string, number>;
  index: number;
  verdicts: ResultRow["verdicts"];
  isWhole: boolean;
}): void {
  for (const [name, verdict] of verdicts) {
    const hasPlace = isWhole || index < (lengths.get(name) ?? 0);
    if (!hasPlace || !isPresent(verdict)) continue;
    const list = lists.get(name) ?? [];
    while (list.length < index) list.push(null);
    list[index] = verdict;
    lists.set(name, list);
  }
}

/**
 * The results with other rows in them, every list as long as it was. Only a row named in
 * `wholeRows` adds cells that the results had no place for.
 */
export function resultsWithRows({
  results,
  rows,
  wholeRows = new Map(),
}: {
  results: PersistedResults;
  rows: ReadonlyMap<string, readonly ResultRow[]>;
  wholeRows?: ReadonlyMap<string, ReadonlySet<number>>;
}): PersistedResults {
  const rowAt = (id: string, index: number): ResultRow => rows.get(id)?.[index] ?? EMPTY_ROW;
  const cellsOf = <Cell>({
    id,
    length,
    pick,
  }: {
    id: string;
    length: number;
    pick: (row: ResultRow) => Cell;
  }): (Cell | null)[] => {
    const whole = wholeRows.get(id) ?? new Set<number>();
    const ends = [...whole].map((index) => {
      const cell = pick(rowAt(id, index));
      return isPresent(cell) ? index + 1 : 0;
    });
    return Array.from({ length: longest([length, ...ends]) }, (_none, index) =>
      index < length || whole.has(index) ? (pick(rowAt(id, index)) ?? null) : null,
    );
  };
  const eachColumn = <Cell>(
    lists: Readonly<Record<string, readonly unknown[]>>,
    pick: (row: ResultRow) => Cell,
  ): Record<string, (Cell | null)[]> =>
    withLists({
      lists,
      names: wholeRows.keys(),
      cellsOf: ({ name, length }) => cellsOf({ id: name, length, pick }),
    });
  // Goes over the verdicts there are, never over every evaluator in every row.
  const verdictsOf = (id: string): Record<string, unknown[]> => {
    const lengths = new Map(
      Object.entries(results.evaluatorResults[id] ?? {}).map(([name, { length }]) => [
        name,
        length,
      ]),
    );
    const lists = new Map(
      [...lengths].map(([name, length]) => [name, Array.from({ length }, (): unknown => null)]),
    );
    for (const [index, { verdicts }] of (rows.get(id) ?? []).entries()) {
      const isWhole = wholeRows.get(id)?.has(index) ?? false;
      placeVerdicts({ lists, lengths, index, verdicts, isWhole });
    }
    return Object.fromEntries(lists);
  };

  return {
    ...results,
    targetOutputs: eachColumn(results.targetOutputs, ({ output }) => output),
    targetMetadata: eachColumn(results.targetMetadata, ({ metadata }) => metadata),
    errors: eachColumn(results.errors, ({ error }) => error),
    evaluatorResults: Object.fromEntries(
      [...new Set([...Object.keys(results.evaluatorResults), ...wholeRows.keys()])]
        .map((id) => [id, verdictsOf(id)] as const)
        .filter(
          ([id, verdicts]) =>
            Object.hasOwn(results.evaluatorResults, id) || Object.keys(verdicts).length > 0,
        ),
    ),
  };
}

/** A copy of a cell that failed with a code only may hold a placeholder as its error. */
export const isErrorCopy = ({ sent, stored }: Pick<ComparedRow, "sent" | "stored">): boolean =>
  isCellCopy({ sent: sent.error, stored: stored.error, isVerdict: false }) ||
  (!!stored.metadata?.domainError && sent.error === PLACEHOLDER_TEXT);

/** Whether a row is the stored one, or an incomplete copy of it. */
export function isRowCopy({ sent, stored, isVerdict, count }: ComparedRow): boolean {
  count?.(CELLS_IN_ROW + sent.verdicts.size + stored.verdicts.size);
  return (
    isMetadataCopy({ sent: sent.metadata, stored: stored.metadata, count }) &&
    isCellCopy({ sent: sent.output, stored: stored.output, isVerdict, count }) &&
    isErrorCopy({ sent, stored }) &&
    [...sent.verdicts].every(([name, verdict]) =>
      isCellCopy({ sent: verdict, stored: stored.verdicts.get(name), isVerdict: true, count }),
    ) &&
    [...stored.verdicts].every(
      ([name, verdict]) =>
        sent.verdicts.has(name) || !sent.evaluators.has(name) || !isPresent(verdict),
    )
  );
}

/** Whether any cell sent holds a placeholder where the stored row's holds none. */
export const rowLacksText = ({
  sent,
  stored,
  count,
}: Pick<ComparedRow, "sent" | "stored" | "count">): boolean =>
  lacksText({ sent: sent.output, stored: stored.output, count }) ||
  lacksText({ sent: sent.error, stored: stored.error }) ||
  lacksText({ sent: sent.metadata?.domainError, stored: stored.metadata?.domainError, count }) ||
  [...sent.verdicts].some(([name, verdict]) =>
    lacksText({ sent: verdict, stored: stored.verdicts.get(name), count }),
  );

/** Whether any cell sent is a copy of the stored row's that lacks some of it. */
export function isRowCutShort({ sent, stored, isVerdict, count }: ComparedRow): boolean {
  type Pair = Pick<ComparedRow, "sent" | "stored">;
  count?.(CELLS_IN_ROW + sent.verdicts.size);
  const copies: ((pair: Pair) => boolean)[] = [
    (pair) =>
      isMetadataCopy({
        sent: pair.sent.metadata ?? {},
        stored: pair.stored.metadata ?? {},
        count,
      }),
    (pair) => isCellCopy({ sent: pair.sent.output, stored: pair.stored.output, isVerdict, count }),
    isErrorCopy,
    ...[...sent.verdicts.keys()].map(
      (name) => (pair: Pair) =>
        isCellCopy({
          sent: pair.sent.verdicts.get(name),
          stored: pair.stored.verdicts.get(name),
          isVerdict: true,
          count,
        }),
    ),
  ];
  return copies.some(
    (isCopy) => isCopy({ sent, stored }) && !isCopy({ sent: stored, stored: sent }),
  );
}
