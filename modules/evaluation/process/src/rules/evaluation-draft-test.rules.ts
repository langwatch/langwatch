/**
 * What testing an unsaved online evaluation reads and answers, pure: the window, the checks on
 * the draft's statement, a trace's variables and the answer row a verdict becomes. ADR-244.
 */
import type { LangWatchQLSelection } from "@langwatch/analytics-contract";
import type { OnlineEvaluationTestTrace } from "@langwatch/evaluation-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";
import type { MonitorMatchPlan, MonitorQueryIssue } from "@langwatch/monitor-contract";

/** How far back a test looks for traces its query matches. */
export const DRAFT_TEST_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** How long one test may run its evaluator calls before the rest are skipped. */
export const DRAFT_TEST_DEADLINE_MS = 60_000;
/** How many evaluator calls one test runs at once. */
export const DRAFT_TEST_CONCURRENCY = 5;

const TRACE_ID_COLUMN = "TraceId";

/** The issues that keep a described statement from being tested, none when it can be. */
export function draftTestIssues({
  selections,
  plan,
}: {
  selections: readonly LangWatchQLSelection[];
  plan: MonitorMatchPlan;
}): MonitorQueryIssue[] {
  const issues: MonitorQueryIssue[] = [];
  const selectsTraceId = selections.some(
    (selection) => (selection.alias ?? selection.text.trim()) === TRACE_ID_COLUMN,
  );
  if (!selectsTraceId) {
    issues.push({
      field: "query",
      code: "trace_id_not_selected",
      message: "Select TraceId, so each row names the trace it was read from.",
    });
  }
  if (plan.variables.length === 0) {
    issues.push({
      field: "query",
      code: "no_variables",
      message: "Select at least one variable with a name, such as ComputedInput AS input.",
    });
  }
  return issues;
}

/** The variables one row of the page pass holds, by the names the query selects them as. */
export function draftVariablesOf({
  row,
  plan,
}: {
  row: Readonly<Record<string, unknown>> | undefined;
  plan: MonitorMatchPlan;
}): Record<string, unknown> {
  return Object.fromEntries(
    plan.variables.map((variable) => [variable.name, row?.[variable.name]]),
  );
}

/** The distinct trace ids of a keys pass, in the order they came. */
export function draftTraceIdsOf(rows: readonly Record<string, unknown>[]): string[] {
  return [...new Set(rows.map((row) => String(row[TRACE_ID_COLUMN])))];
}

/** One trace's answer row: the verdict fields of a processed run, the reason of any other. */
export function draftTestTraceOf({
  traceId,
  variables,
  result,
}: {
  traceId: string;
  variables: Record<string, unknown>;
  result: SingleEvaluationResult;
}): OnlineEvaluationTestTrace {
  const cost = result.status === "error" ? undefined : result.cost;
  const costUsd = cost?.currency.toUpperCase() === "USD" ? cost.amount : null;
  if (result.status !== "processed") {
    return {
      traceId,
      variables,
      status: result.status,
      passed: null,
      score: null,
      label: null,
      details: result.details ?? null,
      costUsd,
    };
  }
  return {
    traceId,
    variables,
    status: "processed",
    passed: result.passed ?? null,
    score: typeof result.score === "number" ? result.score : null,
    label: result.label ?? null,
    details: result.details ?? null,
    costUsd,
  };
}

/** The skip a trace gets when the test's time ran out before its call started. */
export const OUT_OF_TIME: SingleEvaluationResult = {
  status: "skipped",
  details: "The test ran out of time before this trace was judged.",
};
