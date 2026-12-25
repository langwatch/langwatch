/**
 * The results a save may store over the ones held, each cell compared with the one at its place.
 * An incomplete result never replaces a stored one: it keeps that one, or refuses the save.
 * Spec: modules/experiment/specs/experiment-board-save.feature
 */
import { isDeepStrictEqual } from "node:util";

import type { PersistedEvaluationsV3State } from "@langwatch/experiment-contract";

import {
  isCellCopy,
  isLeftOut,
  isMetadataCopy,
  isPresent,
  lacksText,
} from "./experiment-incomplete-cells.rules.ts";
import { lookupKey } from "./experiment-lookup-key.rules.ts";
import {
  type ComparedRow,
  EMPTY_ROW,
  isEmptyRow,
  isErrorCopy,
  isRowCutShort,
  plainColumns,
  type ResultRow,
  resultsWithRows,
  rowLacksText,
  rowsByColumn,
} from "./experiment-result-rows.rules.ts";
import {
  type ComparedColumn,
  comparedColumns,
  holdsNoAnswer,
  rowsByTraceId,
  type SaveContext,
  saveContext,
  textBesideOutput,
} from "./experiment-save-context.rules.ts";
import { holdsAmbiguousRow } from "./experiment-unidentified-rows.rules.ts";

type Board = PersistedEvaluationsV3State;

/** The save cannot be stored without losing or misplacing a result. */
type Refused = Readonly<{ kind: "refused" }>;
const REFUSED: Refused = { kind: "refused" };

/** What to store at one place. A null value is a cell stored empty. */
type Settled<Value> = Readonly<{ kind: "settled"; value: Value }>;

/** The stored row, or what an empty one takes, until a run writes its own result. */
type Awaited = Readonly<{ kind: "awaited"; value: ResultRow }>;

/** The rows to store in one column, and which of them wait for a run to write its own result. */
type SettledColumn = Settled<readonly ResultRow[]> & Readonly<{ awaited: ReadonlySet<number> }>;

/** The cell to store, refused when a text was left out of anything but a copy of the stored one. */
function settledCell<Value>({
  sent,
  stored,
  isCopied,
}: {
  sent: Value;
  stored: Value;
  isCopied: boolean;
}): Settled<Value> | Refused {
  if (isCopied) return { kind: "settled", value: stored };
  return lacksText({ sent, stored }) ? REFUSED : { kind: "settled", value: sent };
}

/** Whether a placeholder is the answer of an evaluator still stored as running. */
const isAwaitedVerdict = ({ sent, stored }: { sent: unknown; stored: unknown }): boolean =>
  typeof stored === "object" &&
  stored !== null &&
  "status" in stored &&
  stored.status === "running" &&
  lacksText({ sent, stored });

/** The verdicts of a row, each beside the stored one of the same evaluator. */
function settledVerdicts({
  sent,
  stored,
  isSameRun,
  isSameOutput,
}: Readonly<{
  sent: ResultRow["verdicts"];
  stored: ResultRow["verdicts"];
  isSameRun: boolean;
  /** Whether they judge the stored output, or one now cleared. Those of another are no copies. */
  isSameOutput: boolean;
}>): Settled<ResultRow["verdicts"]> | Refused {
  const verdicts = new Map<string, unknown>();
  for (const [name, verdict] of sent) {
    const cell = { sent: verdict, stored: stored.get(name) };
    const isCopied = isSameOutput
      ? isCellCopy({ ...cell, isVerdict: true })
      : isDeepStrictEqual(cell.sent, cell.stored);
    const isAwaited = isSameRun && isAwaitedVerdict(cell);
    const settled = settledCell({ ...cell, isCopied: isCopied || isAwaited });
    if (settled.kind === "refused") return REFUSED;
    verdicts.set(name, settled.value);
  }
  return { kind: "settled", value: verdicts };
}

/** Whether a row was sent without its output, and is no other row without one that moved here. */
const isOutputCleared = ({
  sent,
  save,
}: Readonly<{ sent: ResultRow; save: SaveContext }>): boolean =>
  holdsNoAnswer(sent) && !save.displacedWithoutOutput.has(textBesideOutput(sent));

/** A row that differs from the stored one, cell by cell. Refused when any of its cells is. */
function settledRow({
  sent,
  stored,
  isVerdict,
  save,
}: ComparedRow & Readonly<{ save: SaveContext }>): Settled<ResultRow> | Refused {
  // Other metadata is another run's: only what that run recorded alike is the same cell.
  const isSameRun = isMetadataCopy({ sent: sent.metadata, stored: stored.metadata });
  const isOutputCopied = isSameRun
    ? isCellCopy({ sent: sent.output, stored: stored.output, isVerdict })
    : isDeepStrictEqual(sent.output, stored.output);
  const output = settledCell({
    sent: sent.output,
    stored: stored.output,
    isCopied: isOutputCopied,
  });
  const isErrorCopied = isSameRun ? isErrorCopy({ sent, stored }) : sent.error === stored.error;
  const error = settledCell({ sent: sent.error, stored: stored.error, isCopied: isErrorCopied });
  if (output.kind === "refused" || error.kind === "refused") return REFUSED;

  // Without a trace id, what is beside another output may be of a row that moved here, and so may
  // metadata beside another error. A verdict on the same output may still be an incomplete copy.
  const isSameOutput = isSameRun && (isOutputCopied || isPresent(sent.metadata?.traceId));
  const keepsMetadata = isSameOutput && (isErrorCopied || isPresent(sent.metadata?.traceId));
  const metadata = keepsMetadata ? stored.metadata : sent.metadata;
  const verdicts = settledVerdicts({
    sent: sent.verdicts,
    stored: stored.verdicts,
    isSameRun,
    isSameOutput: isSameOutput || (isSameRun && isOutputCleared({ sent, save })),
  });
  if (verdicts.kind === "refused") return REFUSED;

  return {
    kind: "settled",
    value: {
      output: output.value,
      metadata,
      error: error.value,
      verdicts: verdicts.value,
      evaluators: sent.evaluators,
    },
  };
}

/** A row where nothing is stored that a placeholder could stand for. */
function rowWithoutPlaceholders({
  row,
  isVerdict,
}: {
  row: ResultRow;
  isVerdict: boolean;
}): ResultRow {
  const output = isLeftOut({ value: row.output, isVerdict }) ? null : row.output;
  const error = isLeftOut({ value: row.error, isVerdict: false }) ? null : row.error;
  const isEmptied = output !== row.output || error !== row.error;
  const isLeftEmpty = isEmptied && !isPresent(output) && !isPresent(error);
  const verdicts = new Map(
    [...row.verdicts].map(
      ([name, value]) => [name, isLeftOut({ value, isVerdict: true }) ? null : value] as const,
    ),
  );
  return { ...row, output, error, metadata: isLeftEmpty ? null : row.metadata, verdicts };
}

/** A row beside the stored one, with what tells whether it is stored elsewhere. */
type RowInSave = ComparedRow & Readonly<{ save: SaveContext; inColumn: SaveContext["byTraceId"] }>;

/** The row to store at one place, refused when it is an incomplete copy of one stored elsewhere. */
function placedRow({
  sent,
  stored,
  isVerdict,
  save,
  inColumn,
}: RowInSave): Settled<ResultRow> | Awaited | Refused {
  const traceId = sent.metadata?.traceId;
  const elsewhere =
    traceId && traceId !== stored.metadata?.traceId
      ? (inColumn.get(lookupKey(traceId)) ?? save.byTraceId.get(lookupKey(traceId)))
      : undefined;
  if (elsewhere) {
    const count = save.limit.counterFor({ sent, stored: elsewhere });
    const compared = { sent, stored: elsewhere, isVerdict, count };
    const isIncomplete = isRowCutShort(compared) || rowLacksText(compared);
    return isIncomplete || save.limit.isPassed() ? REFUSED : { kind: "settled", value: sent };
  }
  const row = settledRow({ sent, stored, isVerdict, save });
  if (row.kind === "settled") return row;
  const isNewer = save.isOtherRun || !!traceId;
  const isEmpty = isEmptyRow(stored);
  if (!isNewer && !(save.mayAnswer && isEmpty)) return REFUSED;

  // The stored row stays whole until the run writes its own. An empty one takes the rest of a
  // newer result only: nothing else would tell the next save that the row is still awaited.
  const held = isNewer && isEmpty ? rowWithoutPlaceholders({ row: sent, isVerdict }) : stored;
  return { kind: "awaited", value: held };
}

/** The rows to store in one column, unless the save has to be refused. */
function settledColumn({
  sent,
  stored,
  isVerdict,
  isCopied,
  save,
}: ComparedColumn & Readonly<{ save: SaveContext }>): SettledColumn | Refused {
  const awaited = new Set<number>();
  if (isCopied.every(Boolean)) return { kind: "settled", value: stored, awaited };

  const inColumn = rowsByTraceId(stored);
  const rows: ResultRow[] = [];
  for (const [index, row] of sent.entries()) {
    const own = stored[index] ?? EMPTY_ROW;
    if (isCopied[index]) {
      rows.push(own);
      continue;
    }
    const placed = placedRow({ sent: row, stored: own, isVerdict, save, inColumn });
    if (placed.kind === "refused") return REFUSED;
    rows.push(placed.value);
    if (placed.kind === "awaited") awaited.add(index);
  }
  return { kind: "settled", value: rows, awaited };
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

  const plain = plainColumns([sent, stored]);
  const columns = comparedColumns({ sent: rowsByColumn(results), held, plain });
  const save = saveContext({ held, columns, isNamedRun, isOtherRun });
  const { displaced, limit } = save;
  // A save that names another run holds that run's changes, not moved rows.
  if (!isOtherRun && holdsAmbiguousRow({ columns: [...columns.values()], displaced, limit })) {
    return REFUSED;
  }

  const rows = new Map<string, readonly ResultRow[]>();
  const wholeRows = new Map<string, ReadonlySet<number>>();
  for (const [id, column] of columns) {
    const settled = settledColumn({ ...column, save });
    if (settled.kind === "refused") return REFUSED;
    rows.set(id, settled.value);
    if (settled.awaited.size > 0) wholeRows.set(id, settled.awaited);
  }
  // A board that waits for a run's results does not name that run, so the next save waits too.
  const named = wholeRows.size > 0 ? { ...results, runId: storedRunId } : results;
  const board = { ...sent, results: resultsWithRows({ results: named, rows, wholeRows }) };
  return { kind: "accepted", board };
}
