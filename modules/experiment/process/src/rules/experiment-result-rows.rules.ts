/**
 * A board's results row by row. One column's output, metadata, error and verdicts are read
 * together, since an incomplete copy of a row takes all of them from the same stored row.
 * Spec: modules/experiment/specs/experiment-board-save.feature
 */
import { createHash } from "node:crypto";

import type { PersistedResults, TargetRowMetadata } from "@langwatch/experiment-contract";

import {
  errorWithoutText,
  holdsPlaceholder,
  metadataWithoutCost,
  metadataWithoutText,
  outputWithoutText,
  valueKey,
  verdictWithoutCost,
  verdictWithoutText,
} from "./experiment-incomplete-cells.rules.ts";

/** What one column holds for one row, its verdicts by evaluator. */
export type ResultRow = Readonly<{
  output: unknown;
  metadata: TargetRowMetadata | null | undefined;
  error: string | null | undefined;
  verdicts: Readonly<Record<string, unknown>>;
}>;

/** One column of a save beside the stored one. Its outputs may be verdicts themselves. */
export type ComparedColumn = Readonly<{
  id: string;
  sent: readonly ResultRow[];
  stored: readonly ResultRow[];
  mayHoldVerdicts: boolean;
}>;

export const EMPTY_ROW: ResultRow = {
  output: null,
  metadata: null,
  error: null,
  verdicts: {},
};

export const isPresent = (value: unknown): boolean => value !== null && value !== undefined;

export const isEmptyRow = ({ output, metadata, error, verdicts }: ResultRow): boolean =>
  ![output, metadata, error, ...Object.values(verdicts)].some(isPresent);

/** The same for any two rows that say the same. A digest, since outputs can be long. */
export const rowKey = (row: ResultRow): string =>
  createHash("sha256").update(valueKey(row)).digest("base64");

/** Every column that holds results, by its id. */
export function rowsByColumn(results: PersistedResults): Map<string, ResultRow[]> {
  const { targetOutputs, targetMetadata, errors, evaluatorResults } = results;
  const ids = new Set(
    [targetOutputs, targetMetadata, errors, evaluatorResults].flatMap((held) => Object.keys(held)),
  );
  return new Map(
    [...ids].map((id) => {
      const verdicts = Object.entries(evaluatorResults[id] ?? {});
      const lists = [targetOutputs[id], targetMetadata[id], errors[id]];
      const lengths = [...lists, ...verdicts.map(([, list]) => list)].map(
        (list) => list?.length ?? 0,
      );
      const rows = Array.from({ length: Math.max(...lengths) }, (_none, index) => ({
        output: targetOutputs[id]?.[index],
        metadata: targetMetadata[id]?.[index],
        error: errors[id]?.[index],
        verdicts: Object.fromEntries(verdicts.map(([name, list]) => [name, list[index]])),
      }));
      return [id, rows] as const;
    }),
  );
}

/** The results with other rows in them, every list as long as it was. */
export function resultsWithRows({
  results,
  rows,
}: {
  results: PersistedResults;
  rows: ReadonlyMap<string, readonly ResultRow[]>;
}): PersistedResults {
  const rowAt = (id: string, index: number): ResultRow => rows.get(id)?.[index] ?? EMPTY_ROW;
  const eachRow = <Kept>(
    lists: Record<string, readonly unknown[]>,
    pick: (row: ResultRow) => Kept,
  ): Record<string, Kept[]> =>
    Object.fromEntries(
      Object.entries(lists).map(([id, list]) => [
        id,
        list.map((_value, index) => pick(rowAt(id, index))),
      ]),
    );

  return {
    ...results,
    targetOutputs: eachRow(results.targetOutputs, ({ output }) => output),
    targetMetadata: eachRow(results.targetMetadata, ({ metadata }) => metadata),
    errors: eachRow(results.errors, ({ error }) => error),
    evaluatorResults: Object.fromEntries(
      Object.entries(results.evaluatorResults).map(([id, byEvaluator]) => [
        id,
        Object.fromEntries(
          Object.entries(byEvaluator).map(([name, list]) => [
            name,
            list.map((_verdict, index) => rowAt(id, index).verdicts[name]),
          ]),
        ),
      ]),
    ),
  };
}

const eachVerdict = (
  verdicts: ResultRow["verdicts"],
  copy: (verdict: unknown) => unknown,
): ResultRow["verdicts"] =>
  Object.fromEntries(Object.entries(verdicts).map(([name, verdict]) => [name, copy(verdict)]));

const rowWithoutCost = ({ row, isVerdict }: { row: ResultRow; isVerdict: boolean }): ResultRow => ({
  output: isVerdict ? verdictWithoutCost(row.output) : row.output,
  metadata: metadataWithoutCost(row.metadata),
  error: row.error,
  verdicts: eachVerdict(row.verdicts, verdictWithoutCost),
});

/** A row with a placeholder where each of its texts was. */
export const rowWithoutText = ({
  row,
  isVerdict,
}: {
  row: ResultRow;
  isVerdict: boolean;
}): ResultRow => ({
  output: isVerdict ? verdictWithoutText(row.output) : outputWithoutText(row.output),
  metadata: metadataWithoutText(row.metadata),
  error: errorWithoutText(row.error, row.metadata),
  verdicts: eachVerdict(row.verdicts, verdictWithoutText),
});

/** Each way a stored row may be sent back: with its texts, the row itself first, or without. */
export function copiesOfRow({
  row,
  mayHoldVerdicts,
}: {
  row: ResultRow;
  mayHoldVerdicts: boolean;
}): { withText: ResultRow[]; withoutText: ResultRow[] } {
  const kinds = mayHoldVerdicts ? [true, false] : [false];
  const withText = [row, ...kinds.map((isVerdict) => rowWithoutCost({ row, isVerdict }))];
  const withoutText = withText.flatMap((copy) =>
    kinds.map((isVerdict) => rowWithoutText({ row: copy, isVerdict })),
  );
  return { withText, withoutText };
}

export const rowHoldsPlaceholder = ({
  row,
  mayHoldVerdicts,
}: {
  row: ResultRow;
  mayHoldVerdicts: boolean;
}): boolean =>
  holdsPlaceholder({ value: row.output, isVerdict: mayHoldVerdicts }) ||
  holdsPlaceholder({ value: row.error, isVerdict: false }) ||
  Object.values(row.verdicts).some((value) => holdsPlaceholder({ value, isVerdict: true }));
