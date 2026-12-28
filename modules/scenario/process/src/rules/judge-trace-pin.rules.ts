/**
 * Which trace a run child's judge may read (ADR-229): the one id the child pins before its first
 * agent call, accepted only while no trace with that id exists in the project yet. The first pin
 * claims the run's slot; nothing after it can move the pin to another trace.
 */

/** The run's pin: open until the first claim, then claimed, and finally pinned or refused. */
export type JudgeTracePin =
  | { state: "open" }
  | { state: "claimed"; traceId: string }
  | { state: "pinned"; traceId: string }
  | { state: "refused" };

/** A run that has pinned nothing yet. */
export const OPEN_JUDGE_TRACE_PIN: JudgeTracePin = { state: "open" };

/** What one pin request does to the run's pin. */
export type JudgeTraceClaim =
  | { outcome: "claimed"; pin: JudgeTracePin }
  | { outcome: "already-pinned" }
  | { outcome: "refused"; reason: string };

/**
 * The first request claims the slot; a repeat of the pinned id is a no-op; anything else refuses.
 */
export function claimJudgeTrace({
  pin,
  traceId,
}: {
  pin: JudgeTracePin;
  traceId: string;
}): JudgeTraceClaim {
  if (pin.state === "open") return { outcome: "claimed", pin: { state: "claimed", traceId } };
  if (pin.state === "pinned" && pin.traceId === traceId) return { outcome: "already-pinned" };
  return { outcome: "refused", reason: "this run has already pinned its trace" };
}

/**
 * Settles a claim: a fresh trace id pins, one that already holds spans refuses the run for good.
 */
export function settleJudgeTraceClaim({
  pin,
  traceId,
  isFresh,
}: {
  pin: JudgeTracePin;
  traceId: string;
  isFresh: boolean;
}): JudgeTracePin {
  if (pin.state !== "claimed" || pin.traceId !== traceId) return pin;
  return isFresh ? { state: "pinned", traceId } : { state: "refused" };
}

/** A read is answered only for the trace the run pinned. */
export function mayReadJudgeTrace({
  pin,
  traceId,
}: {
  pin: JudgeTracePin;
  traceId: string;
}): boolean {
  return pin.state === "pinned" && pin.traceId === traceId;
}
