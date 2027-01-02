/**
 * How far before what it judges a live online evaluation reads: the one source for its passes and
 * for Test it on picked traces, so both see the same rows.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { LATE_TRACE_LIMIT_MS } from "@langwatch/trace-contract";

/** How far before the earliest end a conversation check reads. */
export const CONVERSATION_WINDOW_LEAD_MS = 7 * 24 * 60 * 60 * 1000;

/** How far before the earliest trace or conversation judged a live check's read starts. */
export function liveWindowLeadMsOf({ isConversation }: { isConversation: boolean }): number {
  return isConversation ? CONVERSATION_WINDOW_LEAD_MS : LATE_TRACE_LIMIT_MS;
}
