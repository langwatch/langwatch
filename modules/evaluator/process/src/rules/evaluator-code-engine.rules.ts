/**
 * What an online evaluation's code engine checks around a code evaluator's run: the variables it
 * declares, the failure the sandbox reports and the types of the fields it returns (ADR-242).
 * @see modules/evaluation/specs/online-evaluation-code-engine.feature
 */
import type { CodeEvaluatorConfig, SingleEvaluationResult } from "@langwatch/evaluator-contract";

/** The error types a code engine run records, one per way it can fail. */
export const CODE_ENGINE_ERROR_TYPES = {
  variableMissing: "CodeVariableMissing",
  syntax: "CodeSyntaxError",
  timeout: "CodeTimeout",
  raised: "CodeRaised",
  resultInvalid: "CodeResultInvalid",
} as const;

/** The node error type the code block reports for a run it stopped at its time limit. */
const CODE_BLOCK_TIMEOUT = "code_block_timeout";
/** Python's classes for code it could not compile; the code block leads its message with one. */
const SYNTAX_ERROR = /^(SyntaxError|IndentationError|TabError):/;

type CodeEngineError = Extract<SingleEvaluationResult, { status: "error" }>;

const errorOf = ({
  type,
  details,
  traceback,
}: {
  type: string;
  details: string;
  traceback?: string | undefined;
}): CodeEngineError => ({
  status: "error",
  error_type: type,
  details,
  traceback: traceback ? [traceback] : [],
});

/** The variables the code declares that the run's data does not supply, in declared order. */
export function missingCodeVariablesOf({
  inputs,
  data,
}: {
  inputs: CodeEvaluatorConfig["inputs"];
  data: Record<string, unknown>;
}): string[] {
  return inputs
    .map(({ identifier }) => identifier)
    .filter((name) => !Object.hasOwn(data, name) || data[name] === undefined);
}

/** The run refused before the code starts, naming each variable no mapping supplies. */
export function codeVariablesMissingResultOf(missing: readonly string[]): CodeEngineError {
  const named = missing.map((name) => `"${name}"`).join(", ");
  return errorOf({
    type: CODE_ENGINE_ERROR_TYPES.variableMissing,
    details: `The code reads ${named}, which this online evaluation does not supply. Add a variable with that name, or remove it from the code's inputs.`,
  });
}

/** A failed run as the code engine records it: a timeout, code that cannot compile, or a raise. */
export function codeEngineFailureOf({
  error,
  timeoutMs,
}: {
  error: { type: string; message: string; traceback?: string | undefined } | undefined;
  timeoutMs: number;
}): CodeEngineError {
  if (error?.type === CODE_BLOCK_TIMEOUT) {
    const seconds = Math.round(timeoutMs / 100) / 10;
    return errorOf({
      type: CODE_ENGINE_ERROR_TYPES.timeout,
      details: `The code timed out and was stopped. The limit is ${seconds} s, or the engine's own limit where that is shorter.`,
    });
  }
  const message = error?.message ?? "The code evaluator run failed.";
  const traceback = error?.traceback;
  if (SYNTAX_ERROR.test(message)) {
    return errorOf({ type: CODE_ENGINE_ERROR_TYPES.syntax, details: message, traceback });
  }
  return errorOf({ type: CODE_ENGINE_ERROR_TYPES.raised, details: message, traceback });
}

const RESULT_FIELDS = ["passed", "score", "label", "details"] as const;
type ResultField = (typeof RESULT_FIELDS)[number];

const EXPECTED: Readonly<Record<ResultField, string>> = {
  passed: "True or False",
  score: "a number",
  label: "a string",
  details: "a string",
};

function hasExpectedType(field: ResultField, value: unknown): boolean {
  if (field === "passed") return typeof value === "boolean";
  if (field === "score") return typeof value === "number" && Number.isFinite(value);
  return typeof value === "string";
}

function describeValue(value: unknown): string {
  if (typeof value === "string") return `the string ${JSON.stringify(value.slice(0, 40))}`;
  if (typeof value === "number") return `the number ${value}`;
  if (Array.isArray(value)) return "a list";
  return `a ${typeof value === "object" ? "dict" : typeof value}`;
}

/**
 * The code's answer when every field it returns has its type, else an error naming the first that
 * does not. None counts as not returned; at least one of passed, score and label must be there.
 */
export function codeEngineResultOf(answer: Record<string, unknown>): SingleEvaluationResult {
  const present = RESULT_FIELDS.filter(
    (field) => answer[field] !== undefined && answer[field] !== null,
  );
  const wrong = present.find((field) => !hasExpectedType(field, answer[field]));
  if (wrong) {
    return errorOf({
      type: CODE_ENGINE_ERROR_TYPES.resultInvalid,
      details: `The code returned ${wrong} as ${describeValue(answer[wrong])}; return ${EXPECTED[wrong]}.`,
    });
  }
  if (!present.some((field) => field !== "details")) {
    return errorOf({
      type: CODE_ENGINE_ERROR_TYPES.resultInvalid,
      details: "The code returned none of passed, score or label; return at least one.",
    });
  }
  return {
    status: "processed",
    ...Object.fromEntries(present.map((field) => [field, answer[field]])),
  };
}
