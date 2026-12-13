/**
 * The deterministic engine as the editor holds it: the column of the query that is the result,
 * read as Matched or No match or as a score, and whether a match fails. Pure (ADR-247).
 */
import {
  QUERY_DEFAULT_COLUMN,
  QUERY_EVALUATOR_TYPE,
  queryEngineOfSettings,
  type EvaluatorQueryEngine,
  type QueryResultType,
} from "@langwatch/evaluator-contract";

export type QueryJudge = Readonly<{
  resultType: QueryResultType;
  column: string;
  /** Whether a Matched result fails; off, a match passes. */
  failOnMatch: boolean;
}>;

export const DEFAULT_QUERY_JUDGE: QueryJudge = {
  resultType: "matched",
  column: QUERY_DEFAULT_COLUMN,
  failOnMatch: true,
};

export const QUERY_RESULT_TYPES: readonly Readonly<{ value: QueryResultType; label: string }>[] = [
  { value: "matched", label: "Matched or No match" },
  { value: "score", label: "Score" },
];

/** Whether the statement's SELECT list names TraceId, which the micro-batch keys its rows by. */
export function selectsTraceId(statement: string): boolean {
  const selected = /^\s*SELECT\s+([\s\S]*?)\s+FROM\s/i.exec(statement)?.[1] ?? "";
  return /(^|,)\s*(?:[^,]*\s+AS\s+)?TraceId\s*(?=,|$)/i.test(selected);
}

/** What stops a deterministic evaluation from saving: no TraceId, or a column not selected. */
export function queryJudgeIssuesOf({
  judge,
  variables,
  statement,
}: {
  judge: QueryJudge;
  variables: readonly string[];
  statement: string;
}): string[] {
  const issues: string[] = [];
  if (!selectsTraceId(statement)) {
    issues.push("Select TraceId in the query: each row it returns is one trace's result.");
  }
  if (variables.length === 0) {
    issues.push("Select a column for the result in the query, such as a condition AS matched.");
  } else if (!variables.includes(judge.column)) {
    issues.push(
      `The query does not select ${judge.column || "a column"}. Pick a column it selects.`,
    );
  }
  return issues;
}

/** The column the draft reads, moved to one the query selects when it no longer does. */
export function withQueryColumnFor(judge: QueryJudge, variables: readonly string[]): QueryJudge {
  if (variables.includes(judge.column) || variables.length === 0) return judge;
  return { ...judge, column: variables[0]! };
}

/** A saved deterministic evaluator read into the form. */
export function queryJudgeOfSettings(settings: unknown): QueryJudge {
  const { resultType, column, failOnMatch } = queryEngineOfSettings(settings);
  return { resultType, column, failOnMatch };
}

/** The settings and the engine a deterministic draft saves, as the evaluator stores them. */
export function queryWriteOf(judge: QueryJudge): Readonly<{
  evaluatorType: typeof QUERY_EVALUATOR_TYPE;
  settings: Record<string, unknown>;
  engine: EvaluatorQueryEngine;
}> {
  const { resultType, column, failOnMatch } = judge;
  return {
    evaluatorType: QUERY_EVALUATOR_TYPE,
    settings: { resultType, column, failOnMatch },
    engine: { kind: "query", resultType, column, failOnMatch },
  };
}
