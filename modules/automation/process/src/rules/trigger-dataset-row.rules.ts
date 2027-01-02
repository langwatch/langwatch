/** A dataset row from a rows statement's selected columns (trigger-dataset-rows.feature). */
import { MATCHED_RESULT_SOURCE } from "@langwatch/dataset-contract";

export type TriggerDatasetCell = string | number;

const TRACE_ID_COLUMN = "TraceId";
const EVALUATION_ID_COLUMN = "EvaluationId";

/** A selected value as a dataset cell: text and numbers as they are, the rest as JSON. */
function deriveDatasetCell(value: unknown): TriggerDatasetCell | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "string" || typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;

  return JSON.stringify(value);
}

/** The cells of one row; a column with no value is left out. */
export function datasetCellsOf(
  row: Readonly<Record<string, unknown>>,
): Record<string, TriggerDatasetCell> {
  const cells: Record<string, TriggerDatasetCell> = {};
  for (const [column, value] of Object.entries(row)) {
    const cell = deriveDatasetCell(value);
    if (cell !== undefined) cells[column] = cell;
  }

  return cells;
}

/** The rows a statement returned for one trace; none read back means the trace id alone. */
export function selectedRowsOfTrace(input: {
  rows: readonly Readonly<Record<string, unknown>>[];
  traceId: string;
}): Readonly<Record<string, unknown>>[] {
  const own = input.rows.filter((row) => row[TRACE_ID_COLUMN] === input.traceId);

  return own.length > 0 ? own : [{ [TRACE_ID_COLUMN]: input.traceId }];
}

/** The evaluation a row is about, when the statement selected its id. */
export function deriveRowEvaluationId(row: Readonly<Record<string, unknown>>): string | undefined {
  const id = row[EVALUATION_ID_COLUMN];

  return typeof id === "string" && id !== "" ? id : undefined;
}

/** A stored result a row with no selected id may be about, with the columns a row can show. */
export type TriggerRowCandidate = Readonly<{
  evaluationId: string;
  evaluatorId: string | null;
  evaluatorName: string | null;
  evaluatorType: string | null;
  status: string;
  passed?: boolean | null;
  score?: number | null;
  label?: string | null;
  reason?: string | null;
}>;

/** The selected columns a stored result can contradict, read as the row would show them. */
const CANDIDATE_COLUMNS: Readonly<Record<string, (run: TriggerRowCandidate) => unknown>> = {
  EvaluatorId: (run) => run.evaluatorId,
  EvaluatorName: (run) => run.evaluatorName,
  EvaluatorType: (run) => run.evaluatorType,
  Status: (run) => run.status,
  Passed: (run) => run.passed,
  Score: (run) => run.score,
  Label: (run) => run.label,
  Reason: (run) => run.reason,
};

function asComparable(value: unknown): unknown {
  return typeof value === "boolean" ? Number(value) : value;
}

/** Whether no column the row selected disagrees with a value the stored result holds. */
function agreesWith(row: Readonly<Record<string, unknown>>, run: TriggerRowCandidate): boolean {
  return Object.entries(CANDIDATE_COLUMNS).every(([column, read]) => {
    const known = read(run);
    if (!(column in row) || known === null || known === undefined) return true;
    return asComparable(row[column]) === asComparable(known);
  });
}

/**
 * The evaluation each row is about: its selected id, else the latest candidate its columns agree
 * with, one not given to an earlier row first. Candidates come latest first.
 */
export function assignRowEvaluationIds(input: {
  rows: readonly Readonly<Record<string, unknown>>[];
  candidates: readonly TriggerRowCandidate[];
}): (string | undefined)[] {
  const taken = new Set(input.rows.flatMap((row) => deriveRowEvaluationId(row) ?? []));
  return input.rows.map((row) => {
    const selected = deriveRowEvaluationId(row);
    if (selected !== undefined) return selected;
    const agreeing = input.candidates.filter((run) => agreesWith(row, run));
    const chosen = agreeing.find((run) => !taken.has(run.evaluationId)) ?? agreeing[0];
    if (chosen !== undefined) taken.add(chosen.evaluationId);
    return chosen?.evaluationId;
  });
}

/** The evaluation's variables beside the selected columns; a selected column keeps its value. */
export function withEvaluationVariables(input: {
  cells: Record<string, TriggerDatasetCell>;
  inputs: Readonly<Record<string, unknown>>;
}): Record<string, TriggerDatasetCell> {
  return { ...datasetCellsOf(input.inputs), ...input.cells };
}

/** How a trace read shows a whole value its reader may not see. */
const HIDDEN_VALUE = /^\[REDACTED\](?: \(visible to .+\))?$/s;

/** The same text as one value, however deeply quoted, of a cell that holds JSON. */
const HIDDEN_VALUE_IN_JSON = /(\\*")\[REDACTED\](?: \(visible to [^"]+?\))?\1/g;

/** A span's typed values once every one of them is hidden. */
const ONLY_EMPTY_VALUES = /^\[?(?:\{"type":"\w+","value":""\},?)+\]?$/;

/** The cell with its hidden values empty; the rest of a JSON cell stays. */
function withoutHiddenValues(cell: string): string {
  if (HIDDEN_VALUE.test(cell)) return "";
  if (!/^\s*[[{]/.test(cell)) return cell;
  const kept = cell.replaceAll(HIDDEN_VALUE_IN_JSON, "$1$1");

  return kept !== cell && ONLY_EMPTY_VALUES.test(kept) ? "" : kept;
}

/** A row whose hidden values are empty, in place of the text that stands for them. */
export function withHiddenCellsEmpty(
  cells: Readonly<Record<string, TriggerDatasetCell>>,
): Record<string, TriggerDatasetCell> {
  return Object.fromEntries(
    Object.entries(cells).map(([column, cell]) => [
      column,
      typeof cell === "string" ? withoutHiddenValues(cell) : cell,
    ]),
  );
}

/** A saved mapping apart: the columns read off the trace, and those the matched result fills. */
export function splitMatchedResultColumns<
  Entry extends Readonly<{ source: string; key?: string | undefined }>,
>(
  mapping: Readonly<Record<string, Entry>>,
): { fromTrace: Record<string, Entry>; fromResult: ReadonlyMap<string, string> } {
  const fromTrace: Record<string, Entry> = {};
  const fromResult = new Map<string, string>();
  for (const [column, entry] of Object.entries(mapping)) {
    if (entry.source === MATCHED_RESULT_SOURCE) fromResult.set(column, entry.key ?? "");
    else fromTrace[column] = entry;
  }

  return { fromTrace, fromResult };
}

/** Whether the columns read anything of the trace but its id, and the cells the id fills. */
export function traceReadOf(input: {
  fromTrace: Readonly<Record<string, Readonly<{ source: string }>>>;
  traceId: string;
}): { needsTrace: boolean; idCells: Record<string, TriggerDatasetCell> } {
  const columns = Object.entries(input.fromTrace);
  const ids = columns.filter(([, { source }]) => source === "trace_id");

  return {
    needsTrace: columns.some(([, { source }]) => source !== "" && source !== "trace_id"),
    idCells: Object.fromEntries(ids.map(([column]) => [column, input.traceId])),
  };
}

/** One row per matched result and trace entry; a value the result does not hold stays empty. */
export function withMatchedResultCells(input: {
  entries: readonly Record<string, TriggerDatasetCell>[];
  results: readonly Readonly<Record<string, TriggerDatasetCell>>[];
  fromResult: ReadonlyMap<string, string>;
}): Record<string, TriggerDatasetCell>[] {
  return input.results.flatMap((cells) => {
    const filled = Object.fromEntries(
      [...input.fromResult].map(([column, key]) => [column, cells[key] ?? ""]),
    );

    return input.entries.map((entry) => ({ ...entry, ...filled }));
  });
}
