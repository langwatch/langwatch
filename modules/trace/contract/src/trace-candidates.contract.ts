/**
 * The traces a job over stored traces walks: ids and times only, from the narrow analytics table.
 * A listed trace is a candidate, since a superseded row may name it at an older time.
 * @see modules/trace/specs/trace-candidates.feature
 */

/** Epoch milliseconds, the end left out. */
export type TraceCandidateRange = Readonly<{ projectId: string; from: number; to: number }>;

export type TraceCandidate = Readonly<{
  traceId: string;
  occurredAt: number;
  /** Null when the trace belongs to no conversation. */
  conversationId: string | null;
  /** A guardrail blocked it before it had an output, so there is no answer to judge. */
  isBlockedWithoutOutput: boolean;
}>;

export type TraceCandidatePageInput = TraceCandidateRange &
  Readonly<{
    limit: number;
    /** The last trace of the previous page; the page goes on with older ones. */
    before?: Readonly<{ occurredAt: number; traceId: string }>;
  }>;

/** The traces whose latest vote in the range is a thumbs down, the latest vote first. */
export type ThumbsDownTracesInput = TraceCandidateRange & Readonly<{ limit: number }>;

/** About `size` traces spread evenly over the range, the same ones on every read. */
export type TraceCandidateSampleInput = TraceCandidateRange &
  Readonly<{
    /** Every trace whose hash is a multiple of this is taken; 1 takes them all. */
    everyNth: number;
    limit: number;
  }>;
