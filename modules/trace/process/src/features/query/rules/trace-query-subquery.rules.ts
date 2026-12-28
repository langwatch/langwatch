import { tenantScope, tenantSet } from "@langwatch/clickhouse-markers";

/**
 * The tenant marker a subquery on `table` carries, expanded by the authorized
 * reader into the proof's fence (ADR-177 block C). Trace and span tables are
 * windowed on their own time; side tables carry the set-only marker.
 */
function tenantMarkerFor(table: string): string {
  switch (table) {
    case "trace_summaries":
      return tenantScope("OccurredAt");
    case "stored_spans":
      return tenantScope("StartTime");
    default:
      return tenantSet();
  }
}

/**
 * A fence spans several tenants that may share a trace id, so every subquery
 * matches on the (tenant, key) pair and is parenthesised whole: ClickHouse
 * reads `NOT (a, b) IN (...)` as `not(a, b) IN (...)`.
 */
export function boundedSubquery(table: string, timeCol: string, innerWhere: string): string {
  return `((TenantId, TraceId) IN (SELECT DISTINCT TenantId, TraceId FROM ${table} WHERE ${tenantMarkerFor(table)} AND ${timeCol} >= fromUnixTimestamp64Milli({timeFrom:Int64}) AND ${timeCol} <= fromUnixTimestamp64Milli({timeTo:Int64}) AND ${innerWhere}))`;
}

/**
 * Traces holding `label` as a current platform label (`trace_labels`, specs/trace-labels.feature):
 * the latest row per (trace, label, source) is not a removal. Not windowed: it is read by its
 * sort key across every month, since a label may be written long after its trace.
 */
export function platformLabelSubquery(labelParam: string): string {
  return `((TenantId, TraceId) IN (SELECT TenantId, TraceId FROM trace_labels WHERE ${tenantSet()} AND Label = {${labelParam}:String} GROUP BY TenantId, TraceId, Label, Source HAVING argMax(Removed, UpdatedAt) = 0))`;
}

/**
 * A membership built here, `NOT IN` when negated: the tenant guard refuses a `NOT` over a bracket
 * naming TenantId, and `(TenantId, key) NOT IN (...)` matches the rows `NOT (... IN ...)` does.
 */
export function wrapMembership(membership: string, negated: boolean): string {
  if (!negated) return membership;
  const at = membership.indexOf(") IN (");
  if (!membership.startsWith("((TenantId, ") || at < 0) {
    throw new Error(
      "wrapMembership takes only a membership built in trace-query-subquery.rules.ts",
    );
  }
  return `${membership.slice(0, at)}) NOT IN (${membership.slice(at + ") IN (".length)}`;
}

/**
 * Match the rows an Instant Eval run judged as passed, or, with `verdict: "not_passed"`, judged and
 * not passed. Dedup is eventual, so each reads the latest verdict per key by `UpdatedAt`; the
 * partition key is bounded to when the run wrote its judgements, not to the trace window.
 */
export function instantEvalJudgmentsSubquery({
  by,
  runParam,
  fromParam,
  untilParam,
  verdict = "passed",
}: {
  by: "trace" | "conversation";
  runParam: string;
  fromParam: string;
  untilParam: string;
  /** The latest verdict kept: passed, or judged and not passed (a skip or failure is neither). */
  verdict?: "passed" | "not_passed";
}): string {
  const where =
    `${tenantSet()} AND RunId = {${runParam}:String}` +
    ` AND CreatedAt >= fromUnixTimestamp64Milli({${fromParam}:Int64})` +
    ` AND CreatedAt <= fromUnixTimestamp64Milli({${untilParam}:Int64})`;
  // A NULL verdict (skipped or failed) reads as 2, so only a latest real "no" is 0.
  const having =
    verdict === "passed"
      ? "argMax(Passed, UpdatedAt) = 1"
      : "argMax(coalesce(Passed, 2), UpdatedAt) = 0";
  // A threads run judges one row per conversation and addresses it by its
  // last trace, so keeping only that trace would show a matched
  // conversation as one turn.
  if (by === "conversation") {
    return (
      `((TenantId, Attributes['gen_ai.conversation.id']) IN (SELECT TenantId, argMax(ThreadId, UpdatedAt) AS MatchedThreadId FROM instant_eval_judgments WHERE ${where}` +
      ` GROUP BY TenantId, TraceId, SpanId, QuestionId HAVING ${having} AND MatchedThreadId != ''))`
    );
  }

  return (
    `((TenantId, TraceId) IN (SELECT TenantId, TraceId FROM instant_eval_judgments WHERE ${where}` +
    ` GROUP BY TenantId, TraceId, SpanId, QuestionId HAVING ${having}))`
  );
}

/**
 * Match traces whose hoisted `scenario.run_id` belongs to a scenario run row
 * passing `innerWhere` against the deduped `simulation_runs` table. Uses the
 * IN-tuple dedup pattern (no FINAL) and bounds StartedAt for partition pruning.
 */
export function scenarioRunSubquery(innerWhere: string): string {
  return `((TenantId, Attributes['scenario.run_id']) IN (
    SELECT TenantId, ScenarioRunId
    FROM simulation_runs
    WHERE ${tenantSet()}
      AND StartedAt >= fromUnixTimestamp64Milli({timeFrom:Int64})
      AND StartedAt <= fromUnixTimestamp64Milli({timeTo:Int64})
      AND ${innerWhere}
      AND (TenantId, ScenarioSetId, BatchRunId, ScenarioRunId, UpdatedAt) IN (
        SELECT TenantId, ScenarioSetId, BatchRunId, ScenarioRunId, max(UpdatedAt)
        FROM simulation_runs
        WHERE ${tenantSet()}
          AND StartedAt >= fromUnixTimestamp64Milli({timeFrom:Int64})
          AND StartedAt <= fromUnixTimestamp64Milli({timeTo:Int64})
        GROUP BY TenantId, ScenarioSetId, BatchRunId, ScenarioRunId
      )
  ))`;
}

/**
 * Match traces with an evaluation whose latest stored version passes
 * `innerWhere`: `evaluation_runs` keeps a row per state change until a merge.
 * IN-tuple dedup, no FINAL, as the evaluation run repository does.
 */
export function latestEvaluationRunsSubquery({
  timeCol,
  scopeWhere,
  innerWhere,
}: {
  timeCol: string;
  /** Narrows both the rows and the dedup scan, e.g. to one evaluator. */
  scopeWhere: string;
  innerWhere: string;
}): string {
  const bounds = `${tenantSet()} AND ${timeCol} >= fromUnixTimestamp64Milli({timeFrom:Int64}) AND ${timeCol} <= fromUnixTimestamp64Milli({timeTo:Int64}) AND ${scopeWhere}`;
  return (
    `((TenantId, TraceId) IN (SELECT DISTINCT TenantId, TraceId FROM evaluation_runs WHERE ${bounds} AND ${innerWhere}` +
    ` AND (TenantId, EvaluationId, UpdatedAt) IN (SELECT TenantId, EvaluationId, max(UpdatedAt) FROM evaluation_runs WHERE ${bounds} GROUP BY TenantId, EvaluationId)))`
  );
}
