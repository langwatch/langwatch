import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";

/**
 * Whether a retryable evaluator failure (the evaluator service still starting, restarting or
 * down) of an evaluation first tried at `firstAttemptAt` goes back to the queue rather than being
 * recorded as an error. `windowMs` is the deployment's setting (evaluatorRetryWindowMinutes).
 */
export function isWithinEvaluationRetryWindow({
  firstAttemptAt,
  now,
  windowMs,
}: {
  firstAttemptAt: number;
  now: number;
  windowMs: number;
}): boolean {
  return now - firstAttemptAt < windowMs;
}

/** The shortest wait before another attempt, and the floor for the first. */
export const EVALUATION_RETRY_BASE_DELAY_MS = 5_000;
/** The longest wait between two attempts. */
export const EVALUATION_RETRY_MAX_DELAY_MS = 10 * 60_000;

/**
 * How long to wait after failed `attempt` (from 1) before the next: doubling from five seconds,
 * never shorter than what the evaluator service asked for (`retryAfterMs`), at most ten minutes.
 * With `backsOff` false every wait is the one asked for.
 */
export function evaluationRetryDelayMs({
  attempt,
  retryAfterMs,
  backsOff = true,
}: {
  attempt: number;
  retryAfterMs: number | undefined;
  backsOff?: boolean;
}): number {
  const doublings = backsOff ? Math.max(0, attempt - 1) : 0;
  const backoff = EVALUATION_RETRY_BASE_DELAY_MS * 2 ** doublings;
  const asked = retryAfterMs ?? EVALUATION_RETRY_BASE_DELAY_MS;
  return Math.min(EVALUATION_RETRY_MAX_DELAY_MS, Math.max(asked, backoff));
}

/** The next attempt of an evaluation whose evaluator could not answer. */
export type PlannedEvaluationRetry = {
  attempt: number;
  firstAttemptAt: number;
  delayMs: number;
  nextAttemptAt: number;
  /** Whether it starts inside the retry window; past it, the failure is recorded instead. */
  inWindow: boolean;
};

/** The next attempt, and whether it starts inside the retry window, measured from the first. */
export function plannedEvaluationRetryOf({
  data,
  askedRetryAfterMs,
  backsOff = true,
  now,
  windowMs,
}: {
  data: Pick<ExecuteEvaluationCommandData, "attempt" | "firstAttemptAt" | "occurredAt">;
  askedRetryAfterMs: unknown;
  /** False where the wait stays the same however many attempts failed. */
  backsOff?: boolean;
  now: number;
  windowMs: number;
}): PlannedEvaluationRetry {
  const attempt = data.attempt ?? 1;
  const retryAfterMs =
    typeof askedRetryAfterMs === "number" && askedRetryAfterMs > 0 ? askedRetryAfterMs : undefined;
  const delayMs = evaluationRetryDelayMs({ attempt, retryAfterMs, backsOff });
  const nextAttemptAt = now + delayMs;
  // A retry the previous release queued names no first attempt, so it keeps that window.
  const firstAttemptAt = attempt === 1 ? now : (data.firstAttemptAt ?? data.occurredAt);
  const inWindow = isWithinEvaluationRetryWindow({ firstAttemptAt, now: nextAttemptAt, windowMs });
  return { attempt, firstAttemptAt, delayMs, nextAttemptAt, inWindow };
}
