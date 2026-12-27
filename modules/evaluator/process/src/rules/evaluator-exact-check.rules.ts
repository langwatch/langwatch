/**
 * When a run of an exact check means the code engine cannot run it on this server at all, and what
 * its reader is told (ADR-292).
 * @see modules/evaluation/specs/exact-checks-on-code-engine.feature
 */
import {
  EXACT_CHECK_ENGINE_UNAVAILABLE,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { WorkflowEngineNotConfiguredError } from "@langwatch/workflow-contract";

export type ExactCheckUnavailability =
  | "settings_not_accepted"
  /** A streamed chunk waits less than a Python process takes to start. */
  | "no_time_for_the_sandbox"
  | "engine_not_configured"
  | "code_blocks_disabled"
  | "code_runner_missing"
  | "library_missing";

/** The node error type of a code runner that was never started. */
const CODE_RUNNER_UNAVAILABLE = "code_runner_unavailable";
const CODE_BLOCKS_DISABLED = /^code blocks are disabled:/;
/** How Go reports that there is no interpreter; an overloaded server fails to start one too. */
const INTERPRETER_MISSING =
  /^(?:fork\/exec |exec: ).*(?:executable file not found|no such file or directory|permission denied)/;
const LIBRARY_MISSING =
  /^ModuleNotFoundError: No module named '(sqlglot|markdown|jsonschema|rapidfuzz)'/;

/** Why the failed run could not have worked on this server, or "ran" for any other failure. */
export function exactCheckFailureKindOf(
  error: { type: string; message: string } | undefined,
): ExactCheckUnavailability | "ran" {
  if (!error) return "ran";
  if (CODE_BLOCKS_DISABLED.test(error.message)) return "code_blocks_disabled";
  if (error.type === CODE_RUNNER_UNAVAILABLE) return "code_runner_missing";
  if (INTERPRETER_MISSING.test(error.message)) return "code_runner_missing";
  if (LIBRARY_MISSING.test(error.message)) return "library_missing";
  return "ran";
}

export const isEngineNotConfigured = (error: unknown): boolean =>
  error instanceof WorkflowEngineNotConfiguredError;

const RUNS_AS_CODE = "This check runs as code, and";
const WHY_UNAVAILABLE: Readonly<Record<ExactCheckUnavailability, string>> = {
  settings_not_accepted:
    "This check was saved with a setting it does not accept. Open the evaluator, correct its settings and save it.",
  no_time_for_the_sandbox:
    "This check runs as code, which takes longer to start than a streamed chunk can wait. Check the whole response instead.",
  engine_not_configured: `${RUNS_AS_CODE} this LangWatch server has no NLP service to run it.`,
  code_blocks_disabled: `${RUNS_AS_CODE} running code is switched off on this LangWatch server.`,
  code_runner_missing: `${RUNS_AS_CODE} this LangWatch server has no Python to run it.`,
  library_missing: `${RUNS_AS_CODE} this LangWatch server's Python has no library it needs.`,
};

/** The error of a check that cannot run on this server; its details say why, never the texts. */
export const exactCheckUnavailableResultOf = (
  reason: ExactCheckUnavailability,
): SingleEvaluationResult => ({
  status: "error",
  error_type: EXACT_CHECK_ENGINE_UNAVAILABLE,
  details: WHY_UNAVAILABLE[reason],
  traceback: [],
});
