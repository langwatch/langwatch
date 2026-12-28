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

export const QUERY_RESULT_TYPE_CHOICES: readonly Readonly<{
  value: QueryResultType;
  label: string;
}>[] = [
  { value: "matched", label: "Matched or No match" },
  { value: "score", label: "Score" },
];

/**
 * What stops a deterministic evaluation from saving: what the parse refuses for the engine (no
 * TraceId output), or a column the query does not select.
 */
export function queryJudgeIssuesOf({
  judge,
  variables,
  deterministicIssues,
  expressions = {},
}: {
  judge: QueryJudge;
  variables: readonly string[];
  deterministicIssues: readonly string[];
  /** What each selected column reads, by name, where the query is held in words. */
  expressions?: Readonly<Record<string, string>>;
}): string[] {
  const issues = [...deterministicIssues];
  const expression = expressions[judge.column];
  if (variables.length === 0) {
    issues.push("Select a column for the result in the query, such as a condition AS matched.");
  } else if (!variables.includes(judge.column)) {
    issues.push(
      `The query does not select ${judge.column || "a column"}. Pick a column it selects.`,
    );
  } else if (expression !== undefined && !canHoldQueryResult(expression)) {
    const want = judge.resultType === "score" ? "a number" : "true or false";
    issues.push(`${judge.column} is text, not ${want}. Pick a column that is ${want}.`);
  }
  return issues;
}

const TEXT_COLUMNS = new Set(["CapturedInput", "CapturedOutput"]);
const TEXT_CALL = /^(llm_readable_trace|tool_names|span_output)\(/;

/** Whether a selected expression can hold a Matched or a score: false for text and lists. */
export function canHoldQueryResult(expression: string): boolean {
  const trimmed = expression.trim();
  if (TEXT_COLUMNS.has(trimmed)) return false;
  return !(TEXT_CALL.test(trimmed) && closesAtEnd(trimmed));
}

/** Whether the expression's first bracket closes on its last character: one whole call. */
function closesAtEnd(expression: string): boolean {
  const unquoted = expression.replace(/'(?:[^'\\]|\\.)*('?)/g, (text, close) =>
    close ? "''" : text,
  );
  let depth = 0;
  for (let index = 0; index < unquoted.length; index += 1) {
    const char = unquoted.charAt(index);
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (depth === 0 && char === ")") return index === unquoted.length - 1;
  }
  return false;
}

/** The sentence's ending when the result column holds text: what the query still has to select. */
export function missingQueryResultWords(resultType: QueryResultType): string {
  return resultType === "score"
    ? " needs a number column to be scored, such as a count AS score"
    : " needs a true or false column to be matched, such as a condition AS matched";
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
