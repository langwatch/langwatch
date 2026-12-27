/** The stored topic and subtopic ids a label count classifies against; topic owns them. */
export interface TraceTopicLabelCountsInput {
  projectId: string;
  topicIds: readonly string[];
  subtopicIds: readonly string[];
}

/**
 * Conversations by their latest topic label. `dangling` names a topic or subtopic not stored,
 * `empty` is the mark a repair leaves when it could not place one, `unlabelled` carries none.
 */
export interface TraceTopicLabelTally {
  resolved: number;
  dangling: number;
  empty: number;
  unlabelled: number;
}

/** One UTC week, Monday first, of the hot-tier window. */
export interface TraceTopicLabelWeek extends TraceTopicLabelTally {
  weekStartMs: number;
}

/** The label counts over the 49-day hot tier, `[windowStartMs, windowEndMs)`. */
export interface TraceTopicLabelCounts {
  windowStartMs: number;
  windowEndMs: number;
  weeks: TraceTopicLabelWeek[];
}

/** A page of a project's traces that carry a topic, newest first, after the last one read. */
export interface TraceTopicAssignmentPageInput {
  projectId: string;
  occurredSinceMs: number;
  occurredBeforeMs: number;
  /** The last trace of the previous page, as `[occurredAtMs, traceId]`. */
  after?: readonly [number, string];
  limit: number;
}

/** One trace's latest topic label, and the conversation it belongs to. */
export interface TraceTopicLabelledTrace {
  traceId: string;
  conversationId: string | null;
  topicId: string;
  subtopicId: string | null;
  occurredAtMs: number;
}

export interface TraceTopicAssignmentPage {
  assignments: TraceTopicLabelledTrace[];
  /** The page's last trace, to read the next page after; absent when the page was not full. */
  next: [number, string] | undefined;
}

/** Whether any trace of `[occurredSinceMs, now)` carries a conversation id. */
export interface TraceConversationPresence {
  hasConversations: boolean;
}
