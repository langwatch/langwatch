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
      error?: unknown;
    }>;

/** A span shed before any call: the spans before it leave it no time to finish. */
export function shedOutcome(): SplitOutcome {
  return { kind: "failed", reason: "busy", retried: false, shed: "backlog" };
}
