/**
 * How often an event stream writes a comment so an idle proxy keeps it open:
 * the ingress cuts a response that sends nothing for 120 s.
 */
export const SSE_KEEPALIVE_INTERVAL_MS = 25_000;

/**
 * A comment line with no blank line after it: a parser skips it and dispatches nothing,
 * so even a client that turns an empty event into an error never sees one.
 */
export const SSE_KEEPALIVE_FRAME = ": ping\n";
