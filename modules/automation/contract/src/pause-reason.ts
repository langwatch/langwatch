/**
 * Why the platform paused an automation, as stored on the row, and the words for each reason.
 * Specs: runaway-automation-containment.feature, trigger-query-microbatch.feature
 */
import { RUNAWAY_PAUSE_EXPLANATION, RUNAWAY_PAUSE_REASON } from "./runaway.ts";

const QUERY_REFUSED_PREFIX = "query_refused:";

/** The privacy settings hide what the automation's query reads; the gates follow the colon. */
export type QueryRefusedPauseReason = `query_refused:${string}`;

export type AutomationPauseReason = typeof RUNAWAY_PAUSE_REASON | QueryRefusedPauseReason;

/** The reason stored for a query refused for these gates, such as `query_refused:input,output`. */
export function queryRefusedPauseReason(gates: readonly string[]): QueryRefusedPauseReason {
  return `${QUERY_REFUSED_PREFIX}${gates.toSorted().join(",")}`;
}

export function isQueryRefusedPauseReason(
  reason: string | null | undefined,
): reason is QueryRefusedPauseReason {
  return reason?.startsWith(QUERY_REFUSED_PREFIX) ?? false;
}

export function isAutomationPauseReason(
  reason: string | null | undefined,
): reason is AutomationPauseReason {
  return reason === RUNAWAY_PAUSE_REASON || isQueryRefusedPauseReason(reason);
}

/** What the refused query reads, in a member's words: "trace input and output", "cost". */
export function withheldWordsOf(reason: QueryRefusedPauseReason): string {
  const gates = new Set(reason.slice(QUERY_REFUSED_PREFIX.length).split(","));
  const words = [
    ...(gates.has("input") ? ["trace input"] : []),
    ...(gates.has("output") ? [gates.has("input") ? "output" : "trace output"] : []),
    ...(gates.has("cost:view") ? ["cost"] : []),
  ];
  const last = words.pop();
  if (last === undefined) return "data";
  return words.length === 0 ? last : `${words.join(", ")} and ${last}`;
}

/** What the member is told: why it stopped and how to switch it back on. */
export function explainAutomationPause(reason: AutomationPauseReason): string {
  if (!isQueryRefusedPauseReason(reason)) return RUNAWAY_PAUSE_EXPLANATION;
  return (
    `Paused: this query reads ${withheldWordsOf(reason)}, which your privacy settings hide from ` +
    "automations. Change the query or the privacy rule, then switch it back on."
  );
}
