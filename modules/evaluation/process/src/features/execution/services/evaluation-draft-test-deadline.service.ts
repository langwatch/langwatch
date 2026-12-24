/** Deadline helpers for testing an unsaved online evaluation (ADR-244). */
import { QueryTimeoutError } from "@langwatch/analytics-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";

import { TIMED_OUT } from "../../../rules/evaluation-draft-test.rules.ts";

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
