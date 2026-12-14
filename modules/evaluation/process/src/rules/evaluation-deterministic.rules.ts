/**
 * A deterministic online evaluation's result, read from a column of its own query: Matched or No
 * match, or a score. No model, no cost. Pure. ADR-247.
 * @see modules/evaluation/specs/online-evaluation-deterministic.feature
 */
import {
  type EvaluatorEngine,
  type EvaluatorQueryEngine,
  readEvaluatorEngine,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { MONITOR_MATCH_PLAN_VERSION, type MonitorWithEvaluator } from "@langwatch/monitor-contract";

/** The labels a Matched or No match result records. */
export const DETERMINISTIC_LABELS = { matched: "Matched", noMatch: "No match" } as const;

/** Why a deterministic run judged nothing. */
export const DETERMINISTIC_SKIP = {
  needsMicrobatch: "The query engine runs only in the one-minute micro-batch",
  needsQuery: "The query engine needs a query at trace level",
  stalePlan: "The query has no current match plan: save the evaluation again to plan it",
  editorOff: "Online evaluation queries are off for this project",
  noValue: "The query computed nothing for this trace",
} as const;

/** A deterministic run's cost, whatever it reports: it calls no model (ADR-247). */
export const DETERMINISTIC_COST = { amount: 0, currency: "USD" } as const;

const TRUE_VALUES: ReadonlySet<unknown> = new Set([true, 1, "true", "1"]);
const FALSE_VALUES: ReadonlySet<unknown> = new Set([false, 0, "false", "0"]);

/** Whether the evaluator version a monitor runs is the query engine. */
export function runsQueryEngine(
  monitor: Partial<Pick<MonitorWithEvaluator, "evaluator">>,
): boolean {
  const { evaluator } = monitor;
  if (!evaluator) return false;
  const reading = readEvaluatorEngine({ ...evaluator, isDecisionModel: () => false });
  return reading.kind === "engine" && reading.engine.kind === "query";
}

/** Whether a deterministic evaluation can be queued for the micro-batch, or why it is dropped. */
export function deterministicQueueingOf(
  monitor: Pick<MonitorWithEvaluator, "query" | "matchPlan" | "level">,
): { kind: "queueable" } | { kind: "dropped"; reason: string } {
  if (!monitor.query || monitor.level !== "trace") {
    return { kind: "dropped", reason: DETERMINISTIC_SKIP.needsQuery };
  }
  if (monitor.matchPlan?.version !== MONITOR_MATCH_PLAN_VERSION) {
    return { kind: "dropped", reason: DETERMINISTIC_SKIP.stalePlan };
  }
  return { kind: "queueable" };
}

export function isQueryEngine(
  engine: EvaluatorEngine | null | undefined,
): engine is EvaluatorQueryEngine {
  return engine?.kind === "query";
}

function shown(value: unknown): string {
  return typeof value === "string" ? `"${value}"` : JSON.stringify(value);
}

function unreadable(column: string, value: unknown, want: string): SingleEvaluationResult {
  return {
    status: "error",
    error_type: "QueryResultUnreadable",
    details: `The query's ${column} is ${shown(value)}, which is not ${want}.`,
    traceback: [],
  };
}

type ScoreReading = { kind: "score"; score: number } | { kind: "unreadable" };

function scoreReadingOf(value: unknown): ScoreReading {
  const parsed = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed)
    ? { kind: "score", score: parsed }
    : { kind: "unreadable" };
}

function matchReadingOf(value: unknown): "matched" | "no_match" | "unreadable" {
  if (TRUE_VALUES.has(value)) return "matched";
  if (FALSE_VALUES.has(value)) return "no_match";
  return "unreadable";
}

/**
 * The result a query engine reads from the variables the micro-batch selected for one trace. No
 * variables means the run did not come from the micro-batch, which is the only place it runs.
 */
export function deterministicResultOf({
  engine,
  variables,
}: {
  engine: EvaluatorQueryEngine;
  variables: Readonly<Record<string, unknown>> | null | undefined;
}): SingleEvaluationResult {
  if (!variables) return { status: "skipped", details: DETERMINISTIC_SKIP.needsMicrobatch };
  const { column } = engine;
  if (!Object.hasOwn(variables, column) || variables[column] === undefined) {
    return {
      status: "error",
      error_type: "QueryResultColumnMissing",
      details: `The query does not select ${column}, the column the result reads. Select it, or pick another column.`,
      traceback: [],
    };
  }
  const value = variables[column];
  if (value === null) return { status: "skipped", details: DETERMINISTIC_SKIP.noValue };
  if (engine.resultType === "score") {
    const reading = scoreReadingOf(value);
    if (reading.kind === "unreadable") return unreadable(column, value, "a number");
    return { status: "processed", score: reading.score, cost: DETERMINISTIC_COST };
  }
  const reading = matchReadingOf(value);
  if (reading === "unreadable") return unreadable(column, value, "true or false");
  const matched = reading === "matched";
  return {
    status: "processed",
    passed: engine.failOnMatch ? !matched : matched,
    label: matched ? DETERMINISTIC_LABELS.matched : DETERMINISTIC_LABELS.noMatch,
    cost: DETERMINISTIC_COST,
  };
}
