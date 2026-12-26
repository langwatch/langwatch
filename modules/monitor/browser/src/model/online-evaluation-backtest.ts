/**
 * Backtest in the editor's Test it column, pure: which column each dataset variable reads, what
 * keeps the run from starting, how a verdict reads, a run's answers so far, and the agreement and
 * tally lines.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import type {
  OnlineEvaluationBacktestResult,
  OnlineEvaluationStoredVerdict,
  OnlineEvaluationTraceBacktestResult,
  OnlineEvaluationTraceBacktestRow,
} from "@langwatch/evaluation-contract";

import { budgetSpentWordsOf } from "./online-evaluation-test-budget.ts";

/** How many past traces or dataset rows a backtest runs on until another count is picked. */
export const BACKTEST_ROW_LIMIT = 20;

/** How many dataset rows one request judges, so their verdicts show page by page. */
export const BACKTEST_PAGE_ROWS = 10;

/** What a backtest reads: past traces the query matched, or a dataset's rows. */
export type BacktestSource = "traces" | "dataset";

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
 * Why the backtest cannot run yet, in the words the pane shows; "" when it can. A variable the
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
export function backtestVerdictWordsOf(row: OnlineEvaluationStoredVerdict): string {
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

type Answer = Pick<OnlineEvaluationBacktestResult, "agreement" | "totalCostUsd" | "hasLateCosts">;

/** What several requests answered, summed. One hidden cost hides them all. */
function summedOf(answers: readonly Answer[]): Answer {
  const costs = answers.flatMap(({ totalCostUsd }) => totalCostUsd ?? []);
  return {
    agreement: {
      matched: answers.reduce((sum, { agreement }) => sum + agreement.matched, 0),
      compared: answers.reduce((sum, { agreement }) => sum + agreement.compared, 0),
    },
    totalCostUsd: costs.length < answers.length ? null : costs.reduce((sum, cost) => sum + cost, 0),
    hasLateCosts: answers.some((answer) => answer.hasLateCosts),
  };
}

/** A backtest on a dataset as far as it got: each request answers one page of its rows. */
export type DatasetBacktestProgress = OnlineEvaluationBacktestResult &
  Readonly<{
    /** How many rows the run is over: the picked count, or every row of a smaller dataset. */
    asked: number;
    /** The spent budget that ended the run before its last page. */
    stoppedBy?: unknown;
  }>;

export function datasetBacktestProgressOf({
  answers,
  limit,
  stoppedBy,
}: {
  answers: readonly OnlineEvaluationBacktestResult[];
  limit: number;
  stoppedBy?: unknown;
}): DatasetBacktestProgress {
  const rowCount = answers.at(-1)?.rowCount ?? 0;
  return {
    rows: answers.flatMap(({ rows }) => rows),
    rowCount,
    asked: Math.min(limit, rowCount),
    ...summedOf(answers),
    ...(stoppedBy === undefined ? {} : { stoppedBy }),
  };
}

const COUNT = new Intl.NumberFormat("en-US");

/** "Runs the judge on the first 20 of 60 rows. Costs about $0.04 to run." */
export function datasetPlanLineOf({
  limit,
  rowCount,
  costWordsOf,
}: {
  limit: number;
  /** How many rows the dataset holds; undefined until it is known. */
  rowCount: number | undefined;
  /** What judging this many rows is expected to cost; "" when it has no price. */
  costWordsOf: (count: number) => string;
}): string {
  if (rowCount === 0) return "This dataset has no rows.";
  const count = Math.min(limit, rowCount ?? limit);
  const isWhole = rowCount !== undefined && rowCount <= limit;
  const of = rowCount === undefined ? "" : ` of ${COUNT.format(rowCount)}`;
  const rows = isWhole
    ? `all ${COUNT.format(rowCount)} rows`
    : `the first ${COUNT.format(count)}${of} rows`;
  const cost = costWordsOf(count);
  return [`Runs the judge on ${rows}.`, cost && `Costs ${cost} to run.`].filter(Boolean).join(" ");
}

/**
 * The colour a verdict shows in: a pass green and a fail red, as everywhere, whether or not it
 * agrees. An answer that is neither takes its agreement's colour, and grey with none.
 */
export function backtestVerdictToneOf(
  row: Pick<OnlineEvaluationStoredVerdict, "status" | "passed"> & { agrees: boolean | null },
): "green" | "red" | "gray" {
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
  result: Pick<OnlineEvaluationBacktestResult, "agreement">;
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

/** A trace a backtest lists, with the variables the judge reads and, if any, its conversation. */
export type TraceBacktestListed = Pick<
  OnlineEvaluationTraceBacktestRow,
  "traceId" | "conversationId" | "variables"
>;

/** The traces a backtest lists before it judges them. */
export type TraceBacktestListing = Readonly<{
  traces: readonly TraceBacktestListed[];
  hasMore: boolean;
  /** The project's retention in days when it cut the range short. */
  cutToDays: number | null;
  /** The matches the conditions were checked on, when others went unchecked. */
  checkedMatches?: number | undefined;
}>;

/** A backtest on past traces as far as it got: its requests answer a few traces each. */
export type TraceBacktestProgress = TraceBacktestListing &
  Pick<
    OnlineEvaluationTraceBacktestResult,
    "rows" | "agreement" | "totalCostUsd" | "hasLateCosts"
  > &
  /** The spent budget that ended the run before its last trace. */
  Readonly<{ stoppedBy?: unknown }>;

/** The answers so far as one, its rows in the order they were listed. */
export function traceBacktestProgressOf({
  listing,
  answers,
  stoppedBy,
}: {
  listing: TraceBacktestListing;
  answers: readonly OnlineEvaluationTraceBacktestResult[];
  stoppedBy?: unknown;
}): TraceBacktestProgress {
  const byTrace = new Map(answers.flatMap(({ rows }) => rows.map((row) => [row.traceId, row])));
  return {
    ...listing,
    rows: listing.traces.flatMap(({ traceId }) => byTrace.get(traceId) ?? []),
    ...summedOf(answers),
    ...(stoppedBy === undefined ? {} : { stoppedBy }),
  };
}

/** The run with only the traces whose verdict differs from the stored one. */
export function disagreeingTracesOf(result: TraceBacktestProgress): TraceBacktestProgress {
  const rows = result.rows.filter((row) => row.agrees === false);
  const ids = new Set(rows.map((row) => row.traceId));
  return { ...result, rows, traces: result.traces.filter(({ traceId }) => ids.has(traceId)) };
}

/** "12 of 15 agree with the current version", or "" when no verdict could be compared. */
export function traceAgreementLineOf(
  result: Pick<OnlineEvaluationTraceBacktestResult, "agreement">,
): string {
  const { matched, compared } = result.agreement;
  if (compared === 0) return "";
  return `${matched} of ${compared} agree with the current version`;
}

/** The stored verdict a changed row shows as "was fail"; undefined when it did not change. */
export function changedFromWordsOf(
  row: Pick<OnlineEvaluationTraceBacktestRow, "agrees" | "previous">,
): string | undefined {
  if (row.agrees !== false || row.previous === null) return undefined;
  return `was ${backtestVerdictWordsOf(row.previous)}`;
}

/**
 * How the verdicts fell, most frequent first: "pass 12, fail 3, skipped 1". Scores are counted as
 * their spread instead: "scores 0.2 to 0.9, skipped 4".
 */
export function verdictTallyLineOf(rows: readonly OnlineEvaluationStoredVerdict[]): string {
  const scored = rows.filter(
    (row) => row.status === "processed" && row.passed === null && row.label === null,
  );
  const scores = scored.flatMap((row) => (row.score === null ? [] : [row.score]));
  const isSpread = scores.length > 0;
  return answerTallyLineOf({
    answers: rows
      .filter((row) => !(isSpread && scored.includes(row)))
      .map((verdict) => ({ verdict, count: 1 })),
    scores: isSpread ? { min: Math.min(...scores), max: Math.max(...scores) } : null,
  });
}

/** Counted answers as one line, most frequent first, after the spread of the scores if any. */
export function answerTallyLineOf({
  answers,
  scores,
}: {
  answers: readonly Readonly<{ verdict: OnlineEvaluationStoredVerdict; count: number }>[];
  scores: Readonly<{ min: number; max: number }> | null;
}): string {
  const counts = new Map<string, number>();
  for (const { verdict, count } of answers) {
    const words = backtestVerdictWordsOf(verdict);
    counts.set(words, (counts.get(words) ?? 0) + count);
  }
  const parts = [...counts]
    .toSorted(([, a], [, b]) => b - a)
    .map(([words, count]) => `${words} ${COUNT.format(count)}`);
  if (scores === null) return parts.join(", ");
  return [`scores ${scores.min} to ${scores.max}`, ...parts].join(", ");
}

const FAILURE_WORDS: Readonly<Record<string, string>> = {
  online_evaluation_test_unavailable: "Backtest is not on for this project.",
  online_evaluation_backtest_dataset_not_found:
    "The dataset was not found. It may have been archived; pick another one.",
  online_evaluation_backtest_column_missing:
    "The dataset no longer has one of the picked columns. Pick them again.",
  online_evaluation_backtest_topics_unsupported:
    "Topic clustering finds topics over a whole window, so it has no verdict for a single trace or row.",
  online_evaluation_backtest_empty: "There is nothing to judge. Pick another range or dataset.",
  online_evaluation_backtest_stalled: "The backtest stopped making progress. Run it again.",
  validation_error: "The query cannot be run as it is. Fix it in What to evaluate.",
};

/** Why a backtest was refused or ended, by its error code, in the words the pane shows. */
export function backtestCodeWordsOf(code: string | null): string {
  return FAILURE_WORDS[code ?? ""] ?? "Couldn't run the backtest.";
}

/** A refused backtest's words: the wire message is the code slug, which the pane explains. */
export function backtestFailureWordsOf(error: unknown): string {
  const spent = budgetSpentWordsOf(error);
  return spent ?? backtestCodeWordsOf(error instanceof Error ? error.message : null);
}
