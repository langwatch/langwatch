// Safety ceiling for read-time derivations; prevents unbounded reads on pathological trace_ids
export const MAX_DERIVATION_SPANS = 512;

/**
 * Upper bound on spans returned per trace by the spans-join read path: high enough not to
 * truncate a real agentic trace while still bounding a pathologically large one's payload. A
 * trace that reaches it may be truncated, so it is logged and may hold an unread tool call.
 */
export const MAX_SPANS_PER_TRACE = 10_000;
