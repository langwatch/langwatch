/**
 * What backtesting an unsaved online evaluation reads and answers, pure: a dataset row's variables
 * and expected text, a past trace's stored verdict, and whether a verdict matches either.
 * @see modules/evaluation/specs/online-evaluation-backtest.feature
 */
import type {
  OnlineEvaluationStoredVerdict,
  OnlineEvaluationTestInput,
  OnlineEvaluationTestTrace,
  TraceEvaluationData,
} from "@langwatch/evaluation-contract";
import { isJudgeEngine } from "@langwatch/evaluator-contract";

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

/** Whether a draft's answers are categories, which may be named "true" or "false". */
export function isCategoryDraft({
  engine,
  evaluatorType,
}: Pick<OnlineEvaluationTestInput["draft"], "engine" | "evaluatorType">): boolean {
  if (engine && isJudgeEngine(engine)) return engine.resultType === "category";
  return evaluatorType === "langevals/llm_category";
}

/** A label that names an answer; a pass or fail judge's own true or false does not. */
function namesAnAnswer({ label, isCategory }: { label: string; isCategory: boolean }): boolean {
  return isCategory || !["true", "false"].includes(foldedNameOf(label));
}

function foldedNameOf(label: string): string {
  return label.trim().toLowerCase();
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
  isCategory,
}: {
  trace: Pick<OnlineEvaluationTestTrace, "status" | "passed" | "score" | "label">;
  expected: string;
  isCategory: boolean;
}): BacktestAgreement {
  if (expected === "" || trace.status !== "processed") return "not_compared";
  const want = expected.toLowerCase();
  if (trace.label !== null && namesAnAnswer({ label: trace.label, isCategory })) {
    return agreementOf(foldedNameOf(trace.label) === want);
  }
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

const FINISHED = new Set(["processed", "skipped", "error"]);

function finishedAtOf(run: TraceEvaluationData): number {
  const { completedAt, startedAt, scheduledAt } = run.timestamps;
  return completedAt ?? startedAt ?? scheduledAt ?? 0;
}

/**
 * The saved evaluation's latest finished verdict on each trace, by trace id. With `version`, only
 * the runs that evaluator version judged: an older version's verdict answers another prompt. A
 * run finished before `since` was judged by an evaluator this one replaced.
 */
export function storedVerdictsOf({
  runs,
  monitorId,
  version,
  since,
}: {
  runs: readonly TraceEvaluationData[];
  monitorId: string;
  /** When its evaluator was created, epoch milliseconds; 0 when it has none. */
  since: number;
  /** The evaluator version it runs now; null when its evaluator keeps none, and any run counts. */
  version: number | null;
}): Map<string, OnlineEvaluationStoredVerdict> {
  const latest = new Map<string, TraceEvaluationData>();
  for (const run of runs) {
    if (run.evaluatorId !== monitorId || run.traceId === null || !FINISHED.has(run.status)) {
      continue;
    }
    if (version !== null && run.evaluatorVersion !== version) continue;
    if (finishedAtOf(run) < since) continue;
    const kept = latest.get(run.traceId);
    if (kept === undefined || finishedAtOf(run) > finishedAtOf(kept)) latest.set(run.traceId, run);
  }
  return new Map(
    [...latest].map(([traceId, run]) => [
      traceId,
      {
        status: run.status === "processed" || run.status === "skipped" ? run.status : "error",
        passed: run.passed,
        score: run.score,
        label: run.label,
      },
    ]),
  );
}

/**
 * Whether a draft verdict matches the stored one: by name when both named an answer, ignoring
 * case, else pass or fail, else score. Not compared unless both were processed.
 */
export function storedAgreementOf({
  trace,
  previous,
  isCategory,
}: {
  trace: Pick<OnlineEvaluationTestTrace, "status" | "passed" | "score" | "label">;
  previous: OnlineEvaluationStoredVerdict | null;
  isCategory: boolean;
}): BacktestAgreement {
  if (previous === null || trace.status !== "processed" || previous.status !== "processed") {
    return "not_compared";
  }
  const { label } = trace;
  const { label: stored } = previous;
  if (label !== null && stored !== null && namesAnAnswer({ label, isCategory })) {
    return agreementOf(foldedNameOf(label) === foldedNameOf(stored));
  }
  if (trace.passed !== null && previous.passed !== null) {
    return agreementOf(trace.passed === previous.passed);
  }
  if (trace.score !== null && previous.score !== null) {
    return agreementOf(trace.score === previous.score);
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
