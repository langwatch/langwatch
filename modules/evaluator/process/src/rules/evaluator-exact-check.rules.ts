/**
 * When a run of an exact check means the code engine cannot run it on this server at all (ADR-292).
 * @see modules/evaluation/specs/exact-checks-on-code-engine.feature
 */
import {
  EXACT_CHECK_ENGINE_UNAVAILABLE,
  EXACT_CHECK_UNAVAILABLE_TEXTS,
  type ExactCheckUnavailability,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { WorkflowEngineNotConfiguredError } from "@langwatch/workflow-contract";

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

/** The error of a check that cannot run on this server; its details say why, never the texts. */
export const exactCheckUnavailableResultOf = (
  reason: ExactCheckUnavailability,
): SingleEvaluationResult => ({
  status: "error",
  error_type: EXACT_CHECK_ENGINE_UNAVAILABLE,
  details: EXACT_CHECK_UNAVAILABLE_TEXTS[reason],
  traceback: [],
});
