/**
 * How a send its caller gave up on still reports what the provider charged: the caller stops
 * waiting, the send goes on for a while, and its tokens are billed when they come.
 * @see dev/docs/adr/190-instant-evals-routed-judgement-is-priced-from-summed-call-cost.md
 */

/** How long past its own time limit a send given up on may still report what it was charged. */
export const LATE_USAGE_WAIT_MS = 120_000;
