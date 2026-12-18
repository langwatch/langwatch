/** A dataset row from a rows statement's selected columns (trigger-dataset-rows.feature). */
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

/** The evaluation's variables beside the selected columns; a selected column keeps its value. */
export function withEvaluationVariables(input: {
  cells: Record<string, TriggerDatasetCell>;
  inputs: Readonly<Record<string, unknown>>;
}): Record<string, TriggerDatasetCell> {
  return { ...datasetCellsOf(input.inputs), ...input.cells };
}
