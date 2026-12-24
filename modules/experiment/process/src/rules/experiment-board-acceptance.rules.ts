/**
 * The results a save may store. An incomplete copy of a stored row keeps the stored row, also
 * when rows moved; a cell that differs, or that was cleared, is saved as sent.
 * Spec: modules/experiment/specs/experiment-board-save.feature
 */
import {
  type PersistedEvaluationsV3State,
  type PersistedResults,
  persistedResultsSchema,
} from "@langwatch/experiment-contract";

import { holdsPlaceholder, isSameValue } from "./experiment-incomplete-cells.rules.ts";
import { type MovedRows, movedRowsOf } from "./experiment-moved-rows.rules.ts";
import {
  type ComparedColumn,
  copiesOfRow,
  EMPTY_ROW,
  isEmptyRow,
  isPresent,
  type ResultRow,
  resultsWithRows,
  rowHoldsPlaceholder,
  rowKey,
  rowsByColumn,
} from "./experiment-result-rows.rules.ts";

type Board = PersistedEvaluationsV3State;
type ComparedRow = Readonly<{ sent: ResultRow; stored: ResultRow; mayHoldVerdicts: boolean }>;
type Settled<Value> = Readonly<{ value: Value; isCopy: boolean }>;

/** The stored value when the one sent is a copy of it; null for a placeholder that is of none. */
function settle<Value>({
  sent,
  stored,
  copies,
  isPlaceholder,
}: {
  sent: Value;
  stored: Value;
  copies: readonly unknown[];
  isPlaceholder: boolean;
}): Settled<Value> | null {
  if (!isPresent(sent)) return { value: sent, isCopy: !isPresent(stored) };
  if (copies.some((copy) => isSameValue(copy, sent))) return { value: stored, isCopy: true };
  return isPlaceholder ? null : { value: sent, isCopy: false };
}

/**
 * A row settled against the one stored at its place, or null when it holds a placeholder that row
 * does not explain. Other metadata is another run's, whose cells are no copies of this one's.
 */
function rowAtItsPlace({
  sent,
  stored,
  mayHoldVerdicts,
}: ComparedRow): { row: ResultRow; isSameRun: boolean } | null {
  const { withText, withoutText } = copiesOfRow({ row: stored, mayHoldVerdicts });
  const every = [...withText, ...withoutText];
  const isSameRun =
    !isPresent(sent.metadata) ||
    every.some(({ metadata }) => isSameValue(metadata, sent.metadata));
  const copies = isSameRun ? every : [stored];

  const output = settle({
    sent: sent.output,
    stored: stored.output,
    copies: copies.map((copy) => copy.output),
    isPlaceholder: holdsPlaceholder({ value: sent.output, isVerdict: mayHoldVerdicts }),
  });
  const error = settle({
    sent: sent.error,
    stored: stored.error,
    copies: copies.map((copy) => copy.error),
    isPlaceholder: holdsPlaceholder({ value: sent.error, isVerdict: false }),
  });
  if (!output || !error) return null;

  const verdicts: Record<string, unknown> = {};
  for (const [name, verdict] of Object.entries(sent.verdicts)) {
    const settled = settle({
      sent: verdict,
      stored: stored.verdicts[name],
      copies: copies.map((copy) => copy.verdicts[name]),
      isPlaceholder: holdsPlaceholder({ value: verdict, isVerdict: true }),
    });
    if (!settled) return null;
    verdicts[name] = settled.value;
  }

  // Metadata belongs to the output beside it: a different output is another run of the cell.
  const keepsMetadata = isSameRun && output.isCopy && isPresent(sent.metadata);
  const metadata = keepsMetadata ? stored.metadata : sent.metadata;
  return { row: { output: output.value, metadata, error: error.value, verdicts }, isSameRun };
}

/** A row of a save whose rows moved. Null when what its placeholders stand for is not certain. */
function rowThatMoved({
  compared,
  match,
  readsText,
}: {
  compared: ComparedRow;
  match: ReturnType<MovedRows["find"]>;
  readsText: boolean;
}): ResultRow | null {
  const { sent, stored, mayHoldVerdicts } = compared;
  const hidesText = rowHoldsPlaceholder({ row: sent, mayHoldVerdicts });
  if (match === undefined) return hidesText ? null : (rowAtItsPlace(compared)?.row ?? null);
  if (match === "several") return hidesText && !readsText ? null : sent;
  if (!hidesText || readsText || match.key === rowKey(stored)) return match.row;
  // It could as well be the row at its place with one part of it changed.
  return rowAtItsPlace(compared)?.isSameRun ? null : match.row;
}

/** The rows to store, or null when a placeholder stands for no stored result, or for several. */
function acceptedRows(columns: readonly ComparedColumn[]): Map<string, ResultRow[]> | null {
  const moved = movedRowsOf(columns);
  const accepted = new Map<string, ResultRow[]>();
  for (const { id, sent: rows, stored, mayHoldVerdicts } of columns) {
    const kept: ResultRow[] = [];
    for (const [index, sent] of rows.entries()) {
      const compared = { sent, stored: stored[index] ?? EMPTY_ROW, mayHoldVerdicts };
      const row =
        moved && !isEmptyRow(sent)
          ? rowThatMoved({
              compared,
              match: moved.find({ columnId: id, index }),
              readsText: moved.readsText,
            })
          : rowAtItsPlace(compared)?.row;
      if (!row) return null;
      kept.push(row);
    }
    accepted.set(id, kept);
  }
  return accepted;
}

/** A row where nothing is stored that a placeholder could stand for. */
function rowWithoutPlaceholders({
  row,
  mayHoldVerdicts,
}: {
  row: ResultRow;
  mayHoldVerdicts: boolean;
}): ResultRow {
  const hidesOutput = holdsPlaceholder({ value: row.output, isVerdict: mayHoldVerdicts });
  const hidesError = holdsPlaceholder({ value: row.error, isVerdict: false });
  const output = hidesOutput ? null : row.output;
  const error = hidesError ? null : row.error;
  const isLeftEmpty = (hidesOutput || hidesError) && !isPresent(output) && !isPresent(error);
  const verdicts = Object.fromEntries(
    Object.entries(row.verdicts).map(([name, value]) => [
      name,
      holdsPlaceholder({ value, isVerdict: true }) ? null : value,
    ]),
  );
  return { output, error, metadata: isLeftEmpty ? null : row.metadata, verdicts };
}

/** Columns known to hold no verdicts. Any other may, one the board no longer has included. */
function plainColumns(boards: readonly (Board | null | undefined)[]): ReadonlySet<string> {
  const columns = boards.flatMap((board) => {
    // A stored state may predate columns altogether.
    const targets = board?.targets;
    return Array.isArray(targets) ? targets : [];
  });
  const verdicts = new Set(
    columns.filter(({ type }) => type === "evaluator").map(({ id }) => id),
  );
  return new Set(columns.map(({ id }) => id).filter((id) => !verdicts.has(id)));
}

/** The columns of a save, each beside the rows stored for it. */
function comparedColumns({
  results,
  held,
  boards,
}: {
  results: PersistedResults;
  held: ReadonlyMap<string, ResultRow[]>;
  boards: readonly (Board | null | undefined)[];
}): ComparedColumn[] {
  const plain = plainColumns(boards);
  return [...rowsByColumn(results)].map(([id, sent]) => ({
    id,
    sent,
    stored: held.get(id) ?? [],
    mayHoldVerdicts: !plain.has(id),
  }));
}

/** A board saved over none, or over one without results. A placeholder is stored empty. */
export function newBoard(sent: Board): Board {
  const { results } = sent;
  if (!results) return sent;
  const columns = comparedColumns({ results, held: new Map(), boards: [sent] });
  const rows = new Map(
    columns.map(({ id, sent: own, mayHoldVerdicts }) => [
      id,
      own.map((row) => rowWithoutPlaceholders({ row, mayHoldVerdicts })),
    ]),
  );
  return { ...sent, results: resultsWithRows({ results, rows }) };
}

/**
 * The board as it may be stored over the one held now. Null when it holds a placeholder and it is
 * not certain which stored result that stands for.
 */
export function acceptedBoard({
  sent,
  stored,
}: {
  sent: Board;
  stored: Board | null | undefined;
}): Board | null {
  const { results } = sent;
  if (!results) return sent;
  // Stored results that do not read as results hold nothing to compare with.
  const parsed = persistedResultsSchema.safeParse(stored?.results);
  const held = parsed.success ? rowsByColumn(parsed.data) : new Map<string, ResultRow[]>();
  const holdsResults = [...held.values()].some((rows) => rows.some((row) => !isEmptyRow(row)));
  if (!holdsResults) return newBoard(sent);

  const rows = acceptedRows(comparedColumns({ results, held, boards: [sent, stored] }));
  return rows && { ...sent, results: resultsWithRows({ results, rows }) };
}
