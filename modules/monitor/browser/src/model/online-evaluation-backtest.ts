/**
 * The Dataset tab of Test it, pure: which column each variable reads, what keeps the run from
 * starting, how a verdict reads and the agreement line.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import type {
  OnlineEvaluationBacktestResult,
  OnlineEvaluationStoredVerdict,
} from "@langwatch/evaluation-contract";

import { type LimitedRun, limitLabelOf } from "./evaluation-spending-limit.ts";

/** How many dataset rows one run judges. */
export const BACKTEST_ROW_LIMIT = 20;

/** Each variable's column by variable name; an unpicked variable has no entry. */
export type BacktestColumns = Readonly<Record<string, string>>;

/** A variable's column, read as the record's own entry: a variable may be named "constructor". */
export function columnOf({
  columns,
  variable,
}: {
  columns: BacktestColumns;
  variable: string;
}): string | undefined {
  return Object.hasOwn(columns, variable) ? columns[variable] : undefined;
}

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

/**
 * The columns kept from earlier picks that the dataset still has, else the suggestion. A variable
 * picked as "" was cleared, so it has no column and no suggestion.
 */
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
      const column = columnOf({ columns: picked, variable });
      if (column === "") return [];
      const isKept = column !== undefined && columns.includes(column);
      const kept = isKept ? column : columnOf({ columns: suggested, variable });
      return kept === undefined ? [] : [[variable, kept]];
    }),
  );
}

/**
 * Why the run cannot start yet, in the words the pane shows; "" when it can. A variable the
 * judge runs without needs no column, as long as one variable has one.
 */
export function backtestWaitingWordsOf({
  datasetId,
  variables,
  optional = [],
  columns,
}: {
  datasetId: string;
  variables: readonly string[];
  optional?: readonly string[];
  columns: BacktestColumns;
}): string {
  if (datasetId === "") return "Pick a dataset to run the judge on.";
  if (variables.length === 0) return "Add a variable in What to evaluate first.";
  const unpicked = variables.filter((variable) => columnOf({ columns, variable }) === undefined);
  const needed = unpicked.filter((variable) => !optional.includes(variable));
  if (needed.length === 0 && unpicked.length < variables.length) return "";
  if (needed.length === 0) return "Point at least one variable at a column.";
  return `Point ${needed.map((variable) => `{{${variable}}}`).join(", ")} at a column.`;
}

/**
 * A verdict as the pane shows it: the answer, pass or fail, the score, or why none. A pass or
 * fail judge labels its verdict true or false; with neither verdict nor score it is the answer.
 */
export function backtestVerdictWordsOf(
  row: OnlineEvaluationStoredVerdict & Pick<LimitedRun, "details" | "failureCause">,
): string {
  const limit = limitLabelOf(row);
  if (limit !== undefined) return limit.toLowerCase();
  if (row.status === "error") return "error";
  if (row.status === "skipped") return "skipped";
  const isOwnAnswer = row.passed === null && row.score === null;
  if (row.label !== null && (isOwnAnswer || !["true", "false"].includes(row.label))) {
    return row.label;
  }
  if (row.passed !== null) return row.passed ? "pass" : "fail";
  if (row.score !== null) return String(row.score);
  return "no result";
}

/**
 * The colour a verdict shows in: a pass green and a fail red, as everywhere, whether or not it
 * agrees. An answer that is neither takes its agreement's colour, and grey with none.
 */
export function backtestVerdictToneOf(
  row: Pick<OnlineEvaluationStoredVerdict, "status" | "passed"> & {
    agrees: boolean | null;
  } & Pick<LimitedRun, "details" | "failureCause">,
): "green" | "red" | "gray" | "yellow" {
  if (limitLabelOf(row) !== undefined) return "yellow";
  if (row.status === "error") return "red";
  const isGood = row.status === "processed" ? (row.passed ?? row.agrees) : null;
  if (isGood === null) return "gray";
  return isGood ? "green" : "red";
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
export function backtestRowTitleOf(
  row: Readonly<{ rowId: string; variables: Readonly<Record<string, unknown>> }>,
): string {
  const first = Object.values(row.variables)[0];
  const text = typeof first === "string" ? first : JSON.stringify(first ?? "");
  return text.replace(/\s+/g, " ").trim() || `Row ${row.rowId}`;
}

/** A refused run's words: the wire message is the code slug, which the pane explains. */
export function backtestFailureWordsOf(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (message === "online_evaluation_test_unavailable") {
    return "Test it is not on for this project.";
  }
  if (message === "online_evaluation_backtest_dataset_not_found") {
    return "The dataset was not found. It may have been archived; pick another one.";
  }
  if (message === "online_evaluation_backtest_column_missing") {
    return "The dataset no longer has one of the picked columns. Pick them again.";
  }
  if (message === "online_evaluation_backtest_topics_unsupported") {
    return "Topic clustering finds topics over a whole window, so it has no verdict for a single trace or row.";
  }
  if (message === "validation_error") {
    return "The query cannot be run as it is. Fix it in What to evaluate.";
  }
  return "Couldn't run the test.";
}
