/**
 * A background backtest's page arithmetic, folded state and the way it reads, pure (ADR-284).
 * @see modules/evaluation/specs/online-evaluation-backtest-run.feature
 */
import type {
  OnlineEvaluationBacktestRun,
  OnlineEvaluationBacktestRunRow,
  OnlineEvaluationStoredVerdict,
} from "@langwatch/evaluation-contract";

import type {
  EvaluationBacktestFinished,
  EvaluationBacktestPageJudged,
  EvaluationBacktestStarted,
} from "../eventing/evaluation-backtest.events.ts";
import type {
  EvaluationBacktestDefinition,
  EvaluationBacktestSpentBudget,
} from "./evaluation-backtest-definition.rules.ts";
import { backtestTallyOf } from "./evaluation-backtest.rules.ts";
import { TIMED_OUT } from "./evaluation-draft-test.rules.ts";

/** The rows one page judges: one batch of calls, inside a test's own deadline. */
export const BACKTEST_PAGE_ROWS = 10;
/** How long a run may go without a judged page before it ends as failed. */
export const BACKTEST_STALL_MS = 15 * 60 * 1000;
/** A run still stored as running after this long reads as failed: no worker came back to it. */
export const BACKTEST_SILENT_MS = 30 * 60 * 1000;
/** How far back an editor looks for its latest run. */
export const BACKTEST_FOUND_MS = 24 * 60 * 60 * 1000;
export const BACKTEST_STALLED_CODE = "online_evaluation_backtest_stalled";
/** What a row answers when its page was cut short after its call may have been paid for. */
export const BACKTEST_INTERRUPTED = "The run was interrupted while this row was judged.";
/** What a picked trace answers when its page no longer finds it. */
export const BACKTEST_TRACE_GONE = "This trace no longer matches the query.";
const EXCERPT_CHARS = 300;
const DAY_MS = 24 * 60 * 60 * 1000;

/** One row a run judged, or claimed: a claimed row has no verdict yet. */
export type EvaluationBacktestRunRow = Readonly<{
  /** The row's place in the run, from 0. */
  position: number;
  rowId: string;
  /** Null for a dataset row. */
  traceId: string | null;
  conversationId: string | null;
  status: "claimed" | "processed" | "skipped" | "error";
  passed: boolean | null;
  score: number | null;
  label: string | null;
  details: string | null;
  excerpt: string | null;
  expected: string | null;
  previous: OnlineEvaluationStoredVerdict | null;
  agrees: boolean | null;
  costUsd: number | null;
}>;

/** The rows of a run that answered alike, with their scores' spread. */
export type BacktestAnswerCount = Readonly<{
  status: OnlineEvaluationBacktestRunRow["status"];
  passed: boolean | null;
  label: string | null;
  count: number;
  lowestScore: number | null;
  highestScore: number | null;
}>;

/** What a background run adds to a short one: its rows claimed first, its costs written once. */
export type BacktestRunHook = Readonly<{
  /** Rows of the dataset page to judge, so a run ends at its total. */
  rows?: number;
  /** Awaited after the budget check and before the first call. */
  beforeCalls: (rowIds: readonly string[]) => Promise<void>;
  costIdOf: (rowId: string) => string;
}>;

/** What the run's row holds, folded from its events. */
export interface EvaluationBacktestRunState {
  backtestId: string;
  definition: EvaluationBacktestDefinition | null;
  monitorId: string | null;
  userId: string;
  status: OnlineEvaluationBacktestRun["status"];
  spentBudget: EvaluationBacktestSpentBudget | null;
  errorCode: string | null;
  total: number;
  lastPage: number;
  judged: number;
  errors: number;
  matched: number;
  compared: number;
  costUsd: number;
  hasLateCosts: boolean;
  startedAt: number;
  finishedAt: number | null;
}

export function emptyBacktestRun(): EvaluationBacktestRunState {
  return {
    backtestId: "",
    definition: null,
    monitorId: null,
    userId: "",
    status: "running",
    spentBudget: null,
    errorCode: null,
    total: 0,
    lastPage: 0,
    judged: 0,
    errors: 0,
    matched: 0,
    compared: 0,
    costUsd: 0,
    hasLateCosts: false,
    startedAt: 0,
    finishedAt: null,
  };
}

export function isBacktestOver(status: OnlineEvaluationBacktestRun["status"]): boolean {
  return status !== "running" && status !== "stopping";
}

export function startBacktestRun({
  state,
  data,
  at,
}: {
  state: EvaluationBacktestRunState;
  data: EvaluationBacktestStarted;
  at: number;
}): EvaluationBacktestRunState {
  const { backtestId, definition, monitorId, userId, total } = data;
  return { ...state, backtestId, definition, monitorId, userId, total, startedAt: at };
}

/** Adds a page's rows; a page the run already counted changes nothing. */
export function countBacktestPage({
  state,
  data,
}: {
  state: EvaluationBacktestRunState;
  data: EvaluationBacktestPageJudged;
}): EvaluationBacktestRunState {
  if (data.page <= state.lastPage) return state;
  const { matched, compared } = backtestTallyOf(data.rows.map((row) => row.agrees));
  return {
    ...state,
    lastPage: data.page,
    judged: state.judged + data.rows.length,
    errors: state.errors + data.rows.filter((row) => row.status === "error").length,
    matched: state.matched + matched,
    compared: state.compared + compared,
    costUsd: state.costUsd + data.rows.reduce((sum, row) => sum + (row.costUsd ?? 0), 0),
    hasLateCosts: state.hasLateCosts || data.hasLateCosts,
  };
}

/** The run's ending; the first one stands. */
export function endBacktestRun({
  state,
  data,
  at,
}: {
  state: EvaluationBacktestRunState;
  data: EvaluationBacktestFinished;
  at: number;
}): EvaluationBacktestRunState {
  if (isBacktestOver(state.status)) return state;
  const { outcome, spentBudget, errorCode } = data;
  return { ...state, status: outcome, spentBudget, errorCode, finishedAt: at };
}

/** How a stored run reads now: one that went silent while running reads as failed. */
export function backtestEndingOf({
  state,
  updatedAt,
  nowMs,
}: {
  state: EvaluationBacktestRunState;
  updatedAt: number;
  nowMs: number;
}): Pick<EvaluationBacktestRunState, "status" | "errorCode" | "finishedAt"> {
  if (isBacktestOver(state.status) || nowMs - updatedAt < BACKTEST_SILENT_MS) return state;
  return { status: "failed", errorCode: BACKTEST_STALLED_CODE, finishedAt: updatedAt };
}

/** The run's tally: a verdict that is a score alone counts in the spread, not as an answer. */
export function backtestRunTallyOf(
  counts: readonly BacktestAnswerCount[],
): OnlineEvaluationBacktestRun["tally"] {
  const answers: OnlineEvaluationBacktestRun["tally"]["answers"] = [];
  let scores: OnlineEvaluationBacktestRun["tally"]["scores"] = null;
  for (const { status, passed, label, count, lowestScore, highestScore } of counts) {
    const isScoreAlone = status === "processed" && passed === null && label === null;
    if (isScoreAlone && lowestScore !== null && highestScore !== null) {
      scores = { min: lowestScore, max: highestScore };
    } else {
      answers.push({ status, passed, label, count });
    }
  }
  return { answers, scores };
}

/**
 * The days a trace's row is kept, counted from now: what is left of the trace's own retention,
 * so the row's text goes when the trace does. 0 keeps it, as everywhere.
 */
export function backtestRowRetentionDaysOf({
  retentionDays,
  startedAt,
  nowMs,
}: {
  retentionDays: number;
  startedAt: number;
  nowMs: number;
}): number {
  if (retentionDays === 0) return 0;
  const age = Math.max(0, Math.floor((nowMs - startedAt) / DAY_MS));
  return Math.max(1, retentionDays - age);
}

/** The positions a page judges, from 0: `end` is one past the last. */
export function backtestPageOf({ page, total }: { page: number; total: number }): {
  start: number;
  end: number;
} {
  const start = (page - 1) * BACKTEST_PAGE_ROWS;
  return { start, end: Math.min(start + BACKTEST_PAGE_ROWS, total) };
}

/** The row's first variable as text, cut short, so a list can name the row; "" with none. */
export function backtestExcerptOf(variables: Readonly<Record<string, unknown>>): string {
  const first = Object.values(variables).find((value) => value !== null && value !== undefined);
  const text = typeof first === "string" ? first : (JSON.stringify(first) ?? "");
  return text.slice(0, EXCERPT_CHARS);
}

/** Rows as a page's event names them: ids, verdicts and costs, never text. */
export function backtestPageRowsOf(
  rows: readonly EvaluationBacktestRunRow[],
): Pick<EvaluationBacktestPageJudged, "rows" | "hasLateCosts"> {
  return {
    rows: rows.map(({ rowId, status, passed, score, agrees, costUsd }) => ({
      rowId,
      status: status === "claimed" ? "error" : status,
      passed,
      score,
      agrees,
      costUsd,
    })),
    hasLateCosts: rows.some(
      ({ details }) => details === TIMED_OUT.details || details === BACKTEST_INTERRUPTED,
    ),
  };
}
