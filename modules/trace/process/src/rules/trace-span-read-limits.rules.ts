import type { SpanReadTruncation } from "@langwatch/trace-contract";

/**
 * Upper bound on spans returned per trace by the spans-join read path: high enough not to
 * truncate a real agentic trace while still bounding a pathologically large one's payload. A
 * trace that reaches it may be truncated, so it is logged and may hold an unread tool call.
 */
export const MAX_SPANS_PER_TRACE = 10_000;

/** The cut a span read reports: none while it shows every span the trace holds (tasks#325). */
export function spanReadTruncationOf({
  shown,
  total,
}: {
  shown: number;
  total: number;
}): SpanReadTruncation | null {
  return total > shown ? { shownSpanCount: shown, totalSpanCount: total } : null;
}
