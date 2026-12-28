/**
 * What an online evaluation's code engine checks around a code evaluator's run: the variables it
 * declares, the failure the sandbox reports and the types of the fields it returns (ADR-242).
 * @see modules/evaluation/specs/online-evaluation-code-engine.feature
 */
import {
  CODE_ENGINE_ERROR_TYPES,
  CODE_EVALUATOR_ERROR_TYPE,
  type CodeEvaluatorConfig,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { WorkflowExecutionFailedError } from "@langwatch/workflow-contract";

/** The node error type the code block reports for a run it stopped at its time limit. */
const CODE_BLOCK_TIMEOUT = "code_block_timeout";
/** The node error type for code that never started, because too many runs were in progress. */
const CODE_RUNNER_BUSY = "code_runner_busy";
/** The node error type for a failure inside the run; a raise leads its message with the class. */
const CODE_RUNNER_ERROR = "code_runner_error";
/** A server that runs no code; an older engine follows the colon with what it exposes. */
const CODE_BLOCKS_DISABLED = /^code blocks are disabled:/;
const CODE_NOT_AVAILABLE =
  "Code evaluations are not available on this LangWatch server. Ask your administrator.";
const PYTHON_CLASS = /^[A-Za-z_][A-Za-z0-9_.]*: /;
/** Python's classes for code it could not compile; the code block leads its message with one. */
const SYNTAX_ERROR = /^(SyntaxError|IndentationError|TabError):/;
/** The file name the runner compiles the code under; a runtime parse names another. */
const USER_CODE_FILE = "(<code-block>, line ";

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

/**
 * The variables the code declares that the run's data holds no value for, in declared order: not
 * mapped, or mapped to a source the trace lacks. Empty text, 0 and null are values.
 */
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

/** The run refused before the code starts, naming each variable that has no value. */
export function codeVariablesMissingResultOf(missing: readonly string[]): CodeEngineError {
  const named = missing.map((name) => `"${name}"`).join(", ");
  return errorOf({
    type: CODE_ENGINE_ERROR_TYPES.variableMissing,
    details: `The code reads ${named}, which has no value on this run: the online evaluation does not map it, or the trace has nothing at the source it maps. Map it to a source this trace has, or remove it from the code's inputs.`,
  });
}

/** Whether the run was refused because this server runs no code at all. */
export const isCodeDisabled = (error: { message: string } | undefined): boolean =>
  error !== undefined && CODE_BLOCKS_DISABLED.test(error.message);

function codeRunnerBusyResultOf(): CodeEngineError {
  return errorOf({
    type: CODE_ENGINE_ERROR_TYPES.busy,
    details: "Too many code evaluators are running at once. Try again in a moment.",
  });
}

/** A failed run outside the code engine, in the code's own words; a stopped one is a timeout. */
export function codeRunFailureOf(
  error: { type: string; message: string; traceback?: string | undefined } | undefined,
): CodeEngineError {
  if (error?.type === CODE_RUNNER_BUSY) return codeRunnerBusyResultOf();
  if (isCodeDisabled(error)) {
    return errorOf({ type: CODE_EVALUATOR_ERROR_TYPE, details: CODE_NOT_AVAILABLE });
  }
  const isTimeout = error?.type === CODE_BLOCK_TIMEOUT;
  return errorOf({
    type: isTimeout ? CODE_ENGINE_ERROR_TYPES.timeout : CODE_EVALUATOR_ERROR_TYPE,
    details: error?.message ?? "Code evaluator execution failed",
    traceback: error?.traceback,
  });
}

const PAYLOAD_TOO_LARGE_STATUS = 413;
const MEBIBYTE = 1024 * 1024;

/** What the author reads for a run that threw: the size, when the run was refused for it. */
export function thrownRunDetailsOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (!(error instanceof WorkflowExecutionFailedError)) return error.message;
  const { upstreamStatus, bytes, limitBytes } = error.meta;
  if (upstreamStatus !== PAYLOAD_TOO_LARGE_STATUS) return error.message;
  if (typeof bytes !== "number" || typeof limitBytes !== "number") {
    return "The code and its inputs are too large to run. Send shorter inputs.";
  }
  // Rounded up, so a run just over the limit never reads as the limit itself.
  const size = Math.ceil((bytes / MEBIBYTE) * 10) / 10;
  const limit = Math.floor((limitBytes / MEBIBYTE) * 10) / 10;
  return `The code and its inputs are ${size} MB, over the limit of ${limit} MB. Send shorter inputs.`;
}

/** A failed run as the code engine records it: a timeout, code that cannot compile, or a raise. */
export function codeEngineFailureOf({
  error,
  timeoutMs,
}: {
  error: { type: string; message: string; traceback?: string | undefined } | undefined;
  timeoutMs: number;
}): CodeEngineError {
  if (error?.type === CODE_RUNNER_BUSY) return codeRunnerBusyResultOf();
  if (isCodeDisabled(error)) {
    return errorOf({ type: CODE_ENGINE_ERROR_TYPES.engineFailed, details: CODE_NOT_AVAILABLE });
  }
  if (error?.type === CODE_BLOCK_TIMEOUT) {
    const seconds = Math.round(timeoutMs / 100) / 10;
    return errorOf({
      type: CODE_ENGINE_ERROR_TYPES.timeout,
      details: `The code timed out and was stopped. The limit is ${seconds} s, or the engine's own limit where that is shorter.`,
    });
  }
  const message = error?.message ?? "The code evaluator run failed.";
  const traceback = error?.traceback;
  if (SYNTAX_ERROR.test(message) && message.includes(USER_CODE_FILE)) {
    return errorOf({ type: CODE_ENGINE_ERROR_TYPES.syntax, details: message, traceback });
  }
  if (error?.type === CODE_RUNNER_ERROR && PYTHON_CLASS.test(message)) {
    return errorOf({ type: CODE_ENGINE_ERROR_TYPES.raised, details: message, traceback });
  }
  return errorOf({ type: CODE_ENGINE_ERROR_TYPES.engineFailed, details: message, traceback });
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
