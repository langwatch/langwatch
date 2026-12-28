/** When the kept seven-day summaries are read again though they are still fresh (ADR-275). */
import type { OnlineEvaluationSummaries } from "@langwatch/evaluation-contract";

/**
 * Always while one of them reads as stopped: a budget raised on another page changes no summary
 * here, so opening the list again has to ask.
 */
export function refetchWhileStopped({
  state: { data },
}: {
  state: { data?: Pick<OnlineEvaluationSummaries, "evaluations"> | undefined };
}): boolean | "always" {
  return data?.evaluations.some(({ cappedUntil }) => cappedUntil !== null) ? "always" : true;
}
