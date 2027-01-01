/** How many of a project's traces topic clustering sees, and how many carry a topic. */
export interface TraceTopicClusteringCounts {
  totalTracesCount: number;
  recentTracesCount: number;
  assignedTracesCount: number;
}

/** One trace as clustering reads it: its input text, and its topic when the caller knows it. */
export interface TraceTopicClusteringTrace {
  trace_id: string;
  input: string;
  topic_id: string | null;
  subtopic_id: string | null;
}

export interface TraceTopicClusteringPageInput {
  projectId: string;
  isIncrementalProcessing: boolean;
  topicIds: readonly string[];
  subtopicIds: readonly string[];
  searchAfter?: readonly [number, string];
  /** Only traces that occurred at or after this instant; an incremental run's watermark. */
  occurredSinceMs?: number;
  /** Only traces that occurred before this instant; defaults to now. */
  occurredBeforeMs?: number;
}

export interface TraceTopicClusteringPage {
  traces: TraceTopicClusteringTrace[];
  lastSort: [number, string] | undefined;
  returnedCount: number;
  /** Each returned trace's own OccurredAt, so its topic assignment folds at the trace's time. */
  occurredAtMsByTraceId: Record<string, number>;
  /** Traces whose stored label names a topic that no longer exists, by which side is missing. */
  danglingByTraceId: Record<string, { topic: boolean; subtopic: boolean }>;
}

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

/** The label counts over clustering's 49-day hot tier, `[windowStartMs, windowEndMs)`. */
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

/** Whether a window has traces, and whether any of them has a topic at its latest version. */
export interface TraceTopicPresence {
  hasTraces: boolean;
  hasTopics: boolean;
}

/** Whether any trace of `[occurredSinceMs, now)` carries a conversation id. */
export interface TraceConversationPresence {
  hasConversations: boolean;
}
