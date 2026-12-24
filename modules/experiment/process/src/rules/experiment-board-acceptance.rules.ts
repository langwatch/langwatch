/**
 * The results a save may store over the ones held, each cell compared with the one at its place.
 * An incomplete result never replaces a stored one: it keeps that one, or refuses the save.
 * Spec: modules/experiment/specs/experiment-board-save.feature
 */
import { isDeepStrictEqual } from "node:util";

import type { PersistedEvaluationsV3State } from "@langwatch/experiment-contract";

import {
  holdsPlaceholder,
  isCellCopy,
  isMetadataCopy,
  isPresent,
} from "./experiment-incomplete-cells.rules.ts";
import {
  type ComparedRow,
  EMPTY_ROW,
  isEmptyRow,
  isErrorCopy,
  isRowCopy,
  type ResultRow,
  resultsWithRows,
  rowHoldsPlaceholder,
  rowLacksCost,
  rowsByColumn,
} from "./experiment-result-rows.rules.ts";

type Board = PersistedEvaluationsV3State;

/** One column of a save beside the stored one. */
type ComparedColumn = Readonly<{
  sent: readonly ResultRow[];
  stored: readonly ResultRow[];
  isVerdict: boolean;
  isOtherRun: boolean;
  isNamedRun: boolean;
}>;

/** The save cannot be stored without losing or misplacing a result. */
type Refused = Readonly<{ kind: "refused" }>;
const REFUSED: Refused = { kind: "refused" };

/** What to store at one place. A null value is a cell stored empty. */
type Settled<Value> = Readonly<{ kind: "settled"; value: Value }>;

/** The stored row, or what an empty one takes, until a run writes its own result. */
type Awaited = Readonly<{ kind: "awaited"; value: ResultRow }>;

/** The rows to store in one column, and which of them wait for a run to write its own result. */
type SettledColumn = Settled<readonly ResultRow[]> & Readonly<{ awaited: ReadonlySet<number> }>;

/** The cell to store, refused when it is a placeholder for anything but the stored one. */
function settledCell<Value>({
  sent,
  stored,
  isCopied,
  isVerdict,
}: {
  sent: Value;
  stored: Value;
  isCopied: boolean;
  isVerdict: boolean;
}): Settled<Value> | Refused {
  if (isCopied) return { kind: "settled", value: stored };
  return holdsPlaceholder({ value: sent, isVerdict }) ? REFUSED : { kind: "settled", value: sent };
}

/** Whether a placeholder is the answer of an evaluator still stored as running. */
const isAwaitedVerdict = ({ sent, stored }: { sent: unknown; stored: unknown }): boolean =>
  typeof stored === "object" &&
  stored !== null &&
  "status" in stored &&
  stored.status === "running" &&
  holdsPlaceholder({ value: sent, isVerdict: true });

/** A row that differs from the stored one, cell by cell. Refused when any of its cells is. */
function settledRow({ sent, stored, isVerdict }: ComparedRow): Settled<ResultRow> | Refused {
  // Other metadata is another run's: only what that run recorded alike is the same cell.
  const isSameRun = isMetadataCopy({ sent: sent.metadata, stored: stored.metadata });
  const isOutputCopied = isSameRun
    ? isCellCopy({ sent: sent.output, stored: stored.output, isVerdict })
    : isDeepStrictEqual(sent.output, stored.output);
  const output = settledCell({
    sent: sent.output,
    stored: stored.output,
    isCopied: isOutputCopied,
    isVerdict,
  });
  const error = settledCell({
    sent: sent.error,
    stored: stored.error,
    isCopied: isSameRun ? isErrorCopy({ sent, stored }) : sent.error === stored.error,
    isVerdict: false,
  });
  if (output.kind === "refused" || error.kind === "refused") return REFUSED;

  const verdicts: Record<string, unknown> = {};
  for (const [name, verdict] of Object.entries(sent.verdicts)) {
    const cell = { sent: verdict, stored: stored.verdicts[name] };
    const isCopied = isSameRun
      ? isCellCopy({ ...cell, isVerdict: true }) || isAwaitedVerdict(cell)
      : isDeepStrictEqual(cell.sent, cell.stored);
    const settled = settledCell({ ...cell, isCopied, isVerdict: true });
    if (settled.kind === "refused") return REFUSED;
    verdicts[name] = settled.value;
  }

  // Without a trace id, metadata beside another output may be another run's.
  const keepsMetadata = isSameRun && (isOutputCopied || isPresent(sent.metadata?.traceId));
  const metadata = keepsMetadata ? stored.metadata : sent.metadata;
  const value = { output: output.value, metadata, error: error.value, verdicts };
  return { kind: "settled", value };
}

/** The distinct rows without a trace id, by duration: a copy of a row has that row's own. */
function unidentifiedRows(
  rows: readonly ResultRow[],
): ReadonlyMap<number | undefined, readonly ResultRow[]> {
  const distinct = new Map(
    rows.filter((row) => !row.metadata?.traceId).map((row) => [JSON.stringify(row), row]),
  );
  const byDuration = new Map<number | undefined, ResultRow[]>();
  for (const row of distinct.values()) {
    const duration = row.metadata?.duration;
    const alike = byDuration.get(duration);
    if (alike) alike.push(row);
    else byDuration.set(duration, [row]);
  }
  return byDuration;
}

/**
 * Whether a placeholder row could be another stored row, one no longer at its place. Its trace id
 * would tell, and a save that names another run holds that run's changes, not moved rows.
 */
function holdsAmbiguousRow({
  sent,
  stored,
  isVerdict,
  isOtherRun,
  gone,
}: ComparedColumn & Readonly<{ gone: readonly ResultRow[] }>): boolean {
  if (isOtherRun || gone.length === 0) return false;
  const placeholders = [...sent.entries()].filter(
    ([, row]) => !row.metadata?.traceId && rowHoldsPlaceholder({ row, isVerdict }),
  );
  if (placeholders.length === 0) return false;

  const candidates = unidentifiedRows(gone);
  const differ = (one: ResultRow, other: ResultRow): boolean =>
    !isRowCopy({ sent: one, stored: other, isVerdict }) ||
    !isRowCopy({ sent: other, stored: one, isVerdict });

  return placeholders.some(([index, row]) => {
    const own = stored[index] ?? EMPTY_ROW;
    return (candidates.get(row.metadata?.duration) ?? []).some(
      (other) => isRowCopy({ sent: row, stored: other, isVerdict }) && differ(own, other),
    );
  });
}

/** A row where nothing is stored that a placeholder could stand for. */
function rowWithoutPlaceholders({
  row,
  isVerdict,
}: {
  row: ResultRow;
  isVerdict: boolean;
}): ResultRow {
  const output = holdsPlaceholder({ value: row.output, isVerdict }) ? null : row.output;
  const error = holdsPlaceholder({ value: row.error, isVerdict: false }) ? null : row.error;
  const isEmptied = output !== row.output || error !== row.error;
  const isLeftEmpty = isEmptied && !isPresent(output) && !isPresent(error);
  const verdicts = Object.fromEntries(
    Object.entries(row.verdicts).map(([name, value]) => [
      name,
      holdsPlaceholder({ value, isVerdict: true }) ? null : value,
    ]),
  );
  return { output, error, metadata: isLeftEmpty ? null : row.metadata, verdicts };
}

/** The row to store at one place, refused when it could be, or lacks the cost of, another. */
function placedRow({
  sent,
  stored,
  isVerdict,
  isOtherRun,
  isNamedRun,
  byTraceId,
}: ComparedRow &
  Readonly<{
    isOtherRun: boolean;
    isNamedRun: boolean;
    byTraceId: ReadonlyMap<string | undefined, ResultRow>;
  }>): Settled<ResultRow> | Awaited | Refused {
  const traceId = sent.metadata?.traceId;
  const elsewhere =
    traceId && traceId !== stored.metadata?.traceId ? byTraceId.get(traceId) : undefined;
  if (elsewhere && rowLacksCost({ sent, stored: elsewhere, isVerdict })) return REFUSED;
  const row = settledRow({ sent, stored, isVerdict });
  if (row.kind === "settled") return row;
  const isNewer = isOtherRun || !!traceId;
  const isEmpty = isEmptyRow(stored);
  if (elsewhere || !(isNewer || (isNamedRun && isEmpty))) return REFUSED;

  // The stored row stays whole until the run writes its own. An empty one takes the rest of a
  // newer result only: nothing else would tell the next save that the row is still awaited.
  const held = isNewer && isEmpty ? rowWithoutPlaceholders({ row: sent, isVerdict }) : stored;
  return { kind: "awaited", value: held };
}

/**
 * The rows to store in one column, unless the save has to be refused. `dropped` holds the
 * stored rows of columns no longer sent: a column that stores none may be one of them, renamed.
 */
function settledColumn({
  dropped,
  ...column
}: ComparedColumn & Readonly<{ dropped: readonly ResultRow[] }>): SettledColumn | Refused {
  const { sent, stored, isVerdict, isOtherRun, isNamedRun } = column;
  const awaited = new Set<number>();
  const isCopied = sent.map((row, index) =>
    isRowCopy({ sent: row, stored: stored[index] ?? EMPTY_ROW, isVerdict }),
  );
  const gone = stored.every(isEmptyRow)
    ? dropped
    : stored.filter((row, index) => !isCopied[index] && !isEmptyRow(row));
  if (holdsAmbiguousRow({ ...column, gone })) return REFUSED;
  if (isCopied.every(Boolean)) return { kind: "settled", value: stored, awaited };

  const byTraceId = new Map(stored.map((row) => [row.metadata?.traceId, row]));
  const rows: ResultRow[] = [];
  for (const [index, row] of sent.entries()) {
    const own = stored[index] ?? EMPTY_ROW;
    if (isCopied[index]) {
      rows.push(own);
      continue;
    }
    const placed = placedRow({
      sent: row,
      stored: own,
      isVerdict,
      isOtherRun,
      isNamedRun,
      byTraceId,
    });
    if (placed.kind === "refused") return REFUSED;
    rows.push(placed.value);
    if (placed.kind === "awaited") awaited.add(index);
  }
  return { kind: "settled", value: rows, awaited };
}

/** Columns known to hold no verdicts. Any other may, one the board no longer has included. */
function plainColumns(boards: readonly (Board | null | undefined)[]): ReadonlySet<string> {
  const columns = boards.flatMap((board) => {
    // A stored state may predate columns altogether.
    const targets = board?.targets;
    return Array.isArray(targets) ? targets : [];
  });
  const verdicts = new Set(columns.filter(({ type }) => type === "evaluator").map(({ id }) => id));
  return new Set(columns.map(({ id }) => id).filter((id) => !verdicts.has(id)));
}

/** A board saved over none. A placeholder is stored empty. */
export function newBoard(sent: Board): Board {
  const { results } = sent;
  if (!results) return sent;
  const plain = plainColumns([sent]);
  const rows = new Map(
    [...rowsByColumn(results)].map(([id, own]) => [
      id,
      own.map((row) => rowWithoutPlaceholders({ row, isVerdict: !plain.has(id) })),
    ]),
  );
  return { ...sent, results: resultsWithRows({ results, rows }) };
}

/** The board as it may be stored over the one held now, unless the save is refused. */
export function acceptedBoard({
  sent,
  stored,
}: {
  sent: Board;
  stored: Board | null | undefined;
}): Readonly<{ kind: "accepted"; board: Board }> | Refused {
  const { results } = sent;
  if (!results) return { kind: "accepted", board: sent };
  const held = rowsByColumn(stored?.results ?? {});
  const storedRunId = stored?.results?.runId;
  const isNamedRun = isPresent(results.runId);
  // Where no result is stored, no placeholder can stand for one.
  const isOtherRun = isNamedRun
    ? results.runId !== storedRunId
    : [...held.values()].every((own) => own.every(isEmptyRow));

  const sentRows = rowsByColumn(results);
  const dropped = [...held].flatMap(([id, own]) =>
    sentRows.get(id)?.length ? [] : own.filter((row) => !isEmptyRow(row)),
  );

  const plain = plainColumns([sent, stored]);
  const rows = new Map<string, readonly ResultRow[]>();
  const wholeRows = new Map<string, ReadonlySet<number>>();
  for (const [id, own] of sentRows) {
    const settled = settledColumn({
      sent: own,
      stored: held.get(id) ?? [],
      isVerdict: !plain.has(id),
      isOtherRun,
      isNamedRun,
      dropped,
    });
    if (settled.kind === "refused") return REFUSED;
    rows.set(id, settled.value);
    if (settled.awaited.size > 0) wholeRows.set(id, settled.awaited);
  }
  // A board that waits for a run's results does not name that run, so the next save waits too.
  const named = wholeRows.size > 0 ? { ...results, runId: storedRunId } : results;
  const board = { ...sent, results: resultsWithRows({ results: named, rows, wholeRows }) };
  return { kind: "accepted", board };
}
