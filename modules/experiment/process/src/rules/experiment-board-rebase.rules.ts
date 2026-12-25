/**
 * A sent board brought up to date with one stored since it was read: a result the save changed is
 * the one sent, unless it is an incomplete copy of one replaced since. Any other is the stored one.
 * Spec: modules/experiment/specs/experiment-board-save.feature
 */
import type { PersistedEvaluationsV3State, PersistedResults } from "@langwatch/experiment-contract";

import { isCellCopy, isMetadataCopy } from "./experiment-incomplete-cells.rules.ts";
import {
  EMPTY_ROW,
  isRowCopy,
  isRowCutShort,
  NO_VERDICTS,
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
const heldNames = ({
  sent,
  read,
  stored,
}: Versions<Iterable<string>> & Readonly<{ read: ReadonlySet<string> }>): string[] => [
  ...new Set([...sent, ...[...stored].filter((name) => !read.has(name))]),
];

/** A row past the end of a board's column. Its evaluators tell one removed from one just added. */
const missingRow = ({
  results: { evaluatorResults = {} },
  id,
}: Readonly<{ results: Partial<PersistedResults>; id: string }>): ResultRow => ({
  ...EMPTY_ROW,
  evaluators: new Set(Object.keys(evaluatorResults[id] ?? {})),
});

/** The output with its details and error is one result, and each verdict is another. */
function rebasedRow({
  sent,
  read,
  stored,
  isVerdict,
}: Versions<ResultRow> & Readonly<{ isVerdict: boolean }>): ResultRow {
  const own = { ...sent, ...NO_VERDICTS };
  const isUnchanged = isRowCopy({ sent: own, stored: read, isVerdict });
  const isReplaced = !isRowCopy({ sent: { ...stored, ...NO_VERDICTS }, stored: read, isVerdict });
  // Without a trace id, metadata beside another output or error may be another run's.
  const metadata = sent.metadata?.traceId ? sent.metadata : read.metadata;
  const isIncomplete =
    isMetadataCopy({ sent: sent.metadata, stored: read.metadata }) &&
    isRowCutShort({ sent: { ...own, metadata }, stored: read, isVerdict });
  const keepsStored = isUnchanged || (isReplaced && isIncomplete);
  // An evaluator that the save still holds has a verdict in this row only if either board does.
  const inStored = Object.keys(stored.verdicts);
  const names = heldNames({
    sent: [...Object.keys(sent.verdicts), ...inStored.filter((name) => sent.evaluators.has(name))],
    read: read.evaluators,
    stored: inStored,
  });
  const verdicts = names.map((name) => {
    const cell = { sent: sent.verdicts[name], stored: read.verdicts[name] };
    const isCopied = isCellCopy({ ...cell, isVerdict: true });
    return [name, isCopied ? stored.verdicts[name] : cell.sent] as const;
  });
  return { ...(keepsStored ? stored : sent), verdicts: Object.fromEntries(verdicts) };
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
    read: new Set(rows.read.keys()),
    stored: [...rows.stored.keys()].filter((id) => onBoard.has(id)),
  });

  const plain = plainColumns([sent, read, stored]);
  const rebased = new Map(
    columns.map((id) => {
      const own = rows.sent.get(id) ?? [];
      const held = rows.stored.get(id) ?? [];
      const missing = {
        sent: missingRow({ results, id }),
        read: missingRow({ results: read?.results ?? {}, id }),
      };
      const column = Array.from({ length: Math.max(own.length, held.length) }, (_none, index) =>
        rebasedRow({
          sent: own[index] ?? missing.sent,
          read: rows.read.get(id)?.[index] ?? missing.read,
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
