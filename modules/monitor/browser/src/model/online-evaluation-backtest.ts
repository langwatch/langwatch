/**
 * Backtest in the editor's Test it column, pure: which column each variable reads, what still
 * keeps the run from starting, how a row's verdict reads, and the agreement line.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import type {
  OnlineEvaluationBacktestResult,
  OnlineEvaluationBacktestRow,
} from "@langwatch/evaluation-contract";

/** How many dataset rows one backtest runs on. */
export const BACKTEST_ROW_LIMIT = 20;

/** What a backtest reads: a dataset, or a saved trace search, which cannot run yet. */
export type BacktestSource = "dataset" | "traces";

/** Each variable's column by variable name; an unpicked variable has no entry. */
export type BacktestColumns = Readonly<Record<string, string>>;

/** A column per variable named like it, ignoring case, so a matching dataset needs no picks. */
export function suggestedColumnsOf({
  variables,
  columns,
}: {
  variables: readonly string[];
  columns: readonly string[];
}): Record<string, string> {
  return Object.fromEntries(
    variables.flatMap((variable) => {
      const match = columns.find((column) => column.toLowerCase() === variable.toLowerCase());
      return match === undefined ? [] : [[variable, match]];
    }),
  );
}

/** The columns kept from earlier picks that the dataset still has, else the suggestion. */
export function columnsForDataset({
  variables,
  columns,
  picked,
}: {
  variables: readonly string[];
  columns: readonly string[];
  picked: BacktestColumns;
}): Record<string, string> {
  const suggested = suggestedColumnsOf({ variables, columns });
  return Object.fromEntries(
    variables.flatMap((variable) => {
      const column = picked[variable];
      const kept = column !== undefined && columns.includes(column) ? column : suggested[variable];
      return kept === undefined ? [] : [[variable, kept]];
    }),
  );
}

/** Why the backtest cannot run yet, in the words the pane shows; "" when it can. */
export function backtestWaitingWordsOf({
  datasetId,
  variables,
  columns,
}: {
  datasetId: string;
  variables: readonly string[];
  columns: BacktestColumns;
}): string {
  if (datasetId === "") return "Pick a dataset to run the judge on.";
  if (variables.length === 0) return "Add a variable in What to evaluate first.";
  const unpicked = variables.filter((variable) => columns[variable] === undefined);
  if (unpicked.length === 0) return "";
  return `Point ${unpicked.map((variable) => `{{${variable}}}`).join(", ")} at a column.`;
}

/** A row's verdict as the pane shows it: the answer, pass or fail, the score, or why none. */
export function backtestVerdictWordsOf(row: OnlineEvaluationBacktestRow): string {
  if (row.status === "error") return "error";
  if (row.status === "skipped") return "skipped";
  if (row.label !== null && row.label !== "true" && row.label !== "false") return row.label;
  if (row.passed !== null) return row.passed ? "pass" : "fail";
  if (row.score !== null) return String(row.score);
  return "no result";
}

/** The agreement line over the run, or "" when no row could be compared. */
export function agreementLineOf({
  result,
  expectedColumn,
}: {
  result: OnlineEvaluationBacktestResult;
  expectedColumn: string;
}): string {
  const { matched, compared } = result.agreement;
  if (expectedColumn === "" || compared === 0) return "";
  return `Matches ${expectedColumn}: ${matched} of ${compared}`;
}

/** A row's title: its first variable's text, on one line. */
export function backtestRowTitleOf(row: OnlineEvaluationBacktestRow): string {
  const first = Object.values(row.variables)[0];
  const text = typeof first === "string" ? first : JSON.stringify(first ?? "");
  return text.replace(/\s+/g, " ").trim() || `Row ${row.rowId}`;
}

/** A refused backtest's words: the wire message is the code slug, which the pane explains. */
export function backtestFailureWordsOf(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (message === "online_evaluation_test_unavailable") {
    return "Backtest is not on for this project.";
  }
  if (message === "online_evaluation_backtest_dataset_not_found") {
    return "The dataset was not found. It may have been archived; pick another one.";
  }
  if (message === "online_evaluation_backtest_column_missing") {
    return "The dataset no longer has one of the picked columns. Pick them again.";
  }
  return "Couldn't run the backtest.";
}
