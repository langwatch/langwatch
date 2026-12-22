/**
 * What backtesting an unsaved online evaluation on a dataset reads and answers, pure: a row's
 * variables from its columns, the expected answer's text, and whether a verdict matches it.
 * @see modules/evaluation/specs/online-evaluation-backtest.feature
 */
import type { OnlineEvaluationTestTrace } from "@langwatch/evaluation-contract";

const YES = new Set(["true", "yes", "pass", "passed", "1"]);
const NO = new Set(["false", "no", "fail", "failed", "0"]);

/** How a verdict stands against the expected answer. */
export type BacktestAgreement = "agrees" | "differs" | "not_compared";

/** The columns a backtest names that the dataset does not have, each once. */
export function backtestMissingColumnsOf({
  datasetColumns,
  columns,
  expectedColumn,
}: {
  datasetColumns: readonly string[];
  columns: Readonly<Record<string, string>>;
  expectedColumn: string | null;
}): string[] {
  const named = [...Object.values(columns), ...(expectedColumn === null ? [] : [expectedColumn])];
  return [...new Set(named)].filter((column) => !datasetColumns.includes(column));
}

/** A row's variables: each variable reads its column, an empty cell reading as null. */
export function backtestVariablesOf({
  entry,
  columns,
}: {
  entry: Readonly<Record<string, unknown>>;
  columns: Readonly<Record<string, string>>;
}): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(columns).map(([variable, column]) => [variable, entry[column] ?? null]),
  );
}

/** A cell as the expected answer's text, trimmed; an empty cell reads as "". */
export function expectedTextOf(value: unknown): string {
  if (value === null || value === undefined) return "";
  return (typeof value === "string" ? value : JSON.stringify(value)).trim();
}

function agreementOf(matches: boolean): BacktestAgreement {
  return matches ? "agrees" : "differs";
}

/**
 * Whether a verdict matches the expected answer. A named answer is compared by name, ignoring
 * case; a pass or fail by yes, true or pass against no, false or fail; a score by number. Not
 * compared when the run gave no verdict or the expected text cannot be read that way.
 */
export function backtestAgreementOf({
  trace,
  expected,
}: {
  trace: Pick<OnlineEvaluationTestTrace, "status" | "passed" | "score" | "label">;
  expected: string;
}): BacktestAgreement {
  if (expected === "" || trace.status !== "processed") return "not_compared";
  const want = expected.toLowerCase();
  const label = trace.label?.trim().toLowerCase() ?? null;
  if (label !== null && label !== "true" && label !== "false") return agreementOf(label === want);
  if (trace.passed !== null) {
    if (YES.has(want)) return agreementOf(trace.passed);
    if (NO.has(want)) return agreementOf(!trace.passed);
    return "not_compared";
  }
  if (trace.score !== null) {
    const number = Number(want);
    return Number.isFinite(number) ? agreementOf(number === trace.score) : "not_compared";
  }
  return "not_compared";
}

/** How many compared verdicts matched their expected answer, out of those compared. */
export function backtestTallyOf(agrees: readonly (boolean | null)[]): {
  matched: number;
  compared: number;
} {
  const compared = agrees.filter((agree) => agree !== null);
  return { matched: compared.filter(Boolean).length, compared: compared.length };
}
