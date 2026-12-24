/**
 * A sent board brought up to date with one stored since it was read: a result that the save left
 * as it was read, complete or not, is the stored one, and a result it changed is the one sent.
 * Spec: modules/experiment/specs/experiment-board-save.feature
 */
import type { PersistedEvaluationsV3State } from "@langwatch/experiment-contract";

import { isCellCopy } from "./experiment-incomplete-cells.rules.ts";
import {
  EMPTY_ROW,
  isRowCopy,
  plainColumns,
  type ResultRow,
  resultsWithRows,
  rowsByColumn,
} from "./experiment-result-rows.rules.ts";

type Board = PersistedEvaluationsV3State;
type StoredBoard = Board | null | undefined;

/** The same thing in the board sent, the one read before it and the one stored now. */
type Versions<Value> = Readonly<{ sent: Value; read: Value; stored: Value }>;

/** What the save holds, and what was stored since it was read. */
const heldNames = ({ sent, read, stored }: Versions<readonly string[]>): string[] => [
  ...new Set([...sent, ...stored.filter((name) => !read.includes(name))]),
];

/** The output with its details and error is one result, and each verdict is another. */
function rebasedRow({
  sent,
  read,
  stored,
  isVerdict,
}: Versions<ResultRow> & Readonly<{ isVerdict: boolean }>): ResultRow {
  const isUnchanged = isRowCopy({ sent: { ...sent, verdicts: {} }, stored: read, isVerdict });
  const names = heldNames({
    sent: Object.keys(sent.verdicts),
    read: Object.keys(read.verdicts),
    stored: Object.keys(stored.verdicts),
  });
  const verdicts = names.map((name) => {
    const cell = { sent: sent.verdicts[name], stored: read.verdicts[name] };
    const isCopied = isCellCopy({ ...cell, isVerdict: true });
    return [name, isCopied ? stored.verdicts[name] : cell.sent] as const;
  });
  return { ...(isUnchanged ? stored : sent), verdicts: Object.fromEntries(verdicts) };
}

/** The board to save once another writer has stored over the one that was read. */
export function rebasedBoard({
  sent,
  read,
  stored,
}: Readonly<{ sent: Board; read: StoredBoard; stored: StoredBoard }>): Board {
  const { results } = sent;
  if (!results) return sent;
  const rows = {
    sent: rowsByColumn(results),
    read: rowsByColumn(read?.results ?? {}),
    stored: rowsByColumn(stored?.results ?? {}),
  };
  const onBoard = new Set(sent.targets.map(({ id }) => id));
  const columns = heldNames({
    sent: [...rows.sent.keys()],
    read: [...rows.read.keys()],
    stored: [...rows.stored.keys()].filter((id) => onBoard.has(id)),
  });

  const plain = plainColumns([sent, read, stored]);
  const rebased = new Map(
    columns.map((id) => {
      const own = rows.sent.get(id) ?? [];
      const held = rows.stored.get(id) ?? [];
      const column = Array.from({ length: Math.max(own.length, held.length) }, (_none, index) =>
        rebasedRow({
          sent: own[index] ?? EMPTY_ROW,
          read: rows.read.get(id)?.[index] ?? EMPTY_ROW,
          stored: held[index] ?? EMPTY_ROW,
          isVerdict: !plain.has(id),
        }),
      );
      return [id, column] as const;
    }),
  );
  const run = results.runId === read?.results?.runId ? stored?.results : results;
  return {
    ...sent,
    results: resultsWithRows({
      results: { ...results, runId: run?.runId, versionId: run?.versionId },
      rows: rebased,
      wholeRows: new Map([...rebased].map(([id, own]) => [id, new Set(own.keys())])),
    }),
  };
}
