import type {
  ThumbsDownTracesInput,
  TraceCandidate,
  TraceCandidatePageInput,
  TraceCandidateRange,
  TraceCandidateSampleInput,
} from "@langwatch/trace-contract";

/**
 * The stored traces a background job walks, removed ones left out: those with an origin that no
 * evaluation's own run made, as the evaluation trigger judges.
 * @see modules/trace/specs/trace-candidates.feature
 */
export abstract class TraceCandidateRepository {
  /** One page, newest first, going on after `before`. */
  abstract findPage(input: TraceCandidatePageInput): Promise<TraceCandidate[]>;
  abstract count(input: TraceCandidateRange): Promise<number>;
  abstract findSample(input: TraceCandidateSampleInput): Promise<TraceCandidate[]>;
  /** The traces whose latest vote in the range is a thumbs down, the latest vote first. */
  abstract findThumbsDown(input: ThumbsDownTracesInput): Promise<string[]>;
  /** The distinct prompts the range's traces ran, by the id or handle they carry. */
  abstract findPromptIds(input: TraceCandidateRange): Promise<string[]>;
}
