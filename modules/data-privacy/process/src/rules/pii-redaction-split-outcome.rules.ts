import type { PieceAnswer } from "./pii-redaction-split.rules.ts";

/** Why a run ended without every answer. */
export type SplitFailureReason = "timeout" | "throttled" | "error" | "breaker_open" | "busy";

/**
 * How a text's split calls ended: every answer, or why not. `reason` is the failed piece's first
 * failure and `retryOutcome` its last; `atDeadline`: the deadline ended it, waiting for `reason`;
 * `shed`: `busy` before any call, as the spans before it leave it no time to finish (ADR-207 v14).
 */
export type SplitOutcome =
  | Readonly<{
      kind: "answered";
      answers: PieceAnswer[];
      callDurationsMs: number[];
      retried: boolean;
      /** Calls answered from earlier answers, without calling the model (ADR-213 v3). */
      held?: number;
    }>
  | Readonly<{
      kind: "failed";
      reason: SplitFailureReason;
      retried: boolean;
      retryOutcome?: SplitFailureReason;
      atDeadline?: true;
      shed?: "backlog";
      /** No call was made, so the run cost nothing. */
      unsent?: true;
      error?: unknown;
      /** The calls the model did answer, which cost all the same; absent when none did. */
      callDurationsMs?: number[];
    }>;

/** A span shed before any call: the spans before it leave it no time to finish. */
export function shedOutcome(): SplitOutcome {
  return { kind: "failed", reason: "busy", retried: false, shed: "backlog", unsent: true };
}

/** A try the model did not answer. */
export type FailedCall = Readonly<{
  kind: "failed";
  reason: "timeout" | "throttled" | "error";
  error: unknown;
}>;

/** A try that was not sent: the breaker is open, the slot queue is full, or the run is over. */
export type UnsentCall = Readonly<{ kind: "refused" | "full" | "over" }>;

/** One try of a piece. */
export type CallOutcome =
  | Readonly<{ kind: "answered"; answers: PieceAnswer[]; durationMs: number }>
  | FailedCall
  | UnsentCall;

/** Whether the worker keeps its turn: after an answer or a failure tried again at once. */
export function keepsTurn(outcome: CallOutcome): boolean {
  return (
    outcome.kind === "answered" || (outcome.kind === "failed" && outcome.reason !== "throttled")
  );
}

/** A run's calls so far. */
type RunCalls = Readonly<{
  retried: boolean;
  /** Whether any call was made. */
  dispatched: boolean;
  callDurationsMs: readonly number[];
}>;

function callsMadeOf({ dispatched, callDurationsMs }: RunCalls): {
  callDurationsMs?: number[];
  unsent?: true;
} {
  if (!dispatched) return { unsent: true };
  return callDurationsMs.length > 0 ? { callDurationsMs: [...callDurationsMs] } : {};
}

/** A run whose piece is out of tries, or `stopped` before its next one. */
export function failedRun({
  run,
  failures,
  stopped,
}: {
  run: RunCalls;
  failures: readonly FailedCall[];
  stopped?: "busy" | "breaker_open";
}): SplitOutcome {
  const [first] = failures;
  const last = stopped ?? failures.at(-1)?.reason;
  return {
    kind: "failed",
    reason: first?.reason ?? stopped ?? "error",
    retried: run.retried,
    ...(failures.length > 0 && run.retried && last ? { retryOutcome: last } : {}),
    ...(first ? { error: first.error } : {}),
    ...callsMadeOf(run),
  };
}

/** What a run had when its deadline passed. */
type RunAtDeadline = RunCalls &
  Readonly<{
    throttled: ReadonlySet<unknown>;
    heldByBreaker: number;
  }>;

/**
 * What held a run back as its deadline passed: a full model, the breaker, the slots, or its own
 * calls. A throttled piece is held by the full model until it is sent again, whether it waits,
 * queues for a slot or meets the open breaker.
 */
export function outcomeAtDeadline(run: RunAtDeadline): SplitOutcome {
  return {
    kind: "failed",
    reason: reasonAtDeadline(run),
    retried: run.retried,
    atDeadline: true,
    ...callsMadeOf(run),
  };
}

function reasonAtDeadline({
  throttled,
  heldByBreaker,
  dispatched,
}: RunAtDeadline): SplitFailureReason {
  if (throttled.size > 0) return "throttled";
  if (heldByBreaker > 0) return "breaker_open";
  return dispatched ? "timeout" : "busy";
}
