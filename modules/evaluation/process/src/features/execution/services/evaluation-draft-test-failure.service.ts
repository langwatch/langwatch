/** A thrown evaluator call in an online evaluation test, as that trace's error (ADR-244). */
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";

const logger = createLogger("langwatch:evaluation:draft-test");

/** A thrown run as that trace's error: a handled refusal says why, anything else a reference. */
export function failedRun({
  projectId,
  traceId,
  error,
}: {
  projectId: string;
  traceId: string;
  error: unknown;
}): SingleEvaluationResult {
  if (HandledError.isHandled(error)) {
    return { status: "error", error_type: error.code, details: error.message, traceback: [] };
  }
  const reference = generate("evaluation").toString();
  logger.error(
    {
      projectId,
      traceId,
      reference,
      error: error instanceof Error ? error.message : String(error),
    },
    "An online evaluation test's evaluator call failed",
  );
  const details = `The evaluator failed on this trace (reference ${reference}).`;
  return { status: "error", error_type: "EvaluationTestError", details, traceback: [] };
}
