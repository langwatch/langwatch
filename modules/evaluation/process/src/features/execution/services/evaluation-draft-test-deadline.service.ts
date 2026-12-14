/** Deadline and failure helpers for testing an unsaved online evaluation (ADR-244). */
import { QueryTimeoutError } from "@langwatch/analytics-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";

import { TIMED_OUT } from "../../../rules/evaluation-draft-test.rules.ts";

const logger = createLogger("langwatch:evaluation:draft-test");

/** Settles as out of time once the test's deadline passes. */
export function outOfTimeWhen(signal: AbortSignal): Promise<SingleEvaluationResult> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve(TIMED_OUT);
    else signal.addEventListener("abort", () => resolve(TIMED_OUT), { once: true });
  });
}

/** The read, or a refusal as too slow once the test's deadline passes first. */
export function beforeDeadline<T>({
  read,
  signal,
  deadlineMs,
}: {
  read: Promise<T>;
  signal: AbortSignal;
  deadlineMs: number;
}): Promise<T> {
  read.catch(() => undefined);
  const late = new Promise<never>((_, reject) => {
    const refuse = () => reject(new QueryTimeoutError(deadlineMs));
    if (signal.aborted) refuse();
    else signal.addEventListener("abort", refuse, { once: true });
  });
  return Promise.race([read, late]);
}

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
