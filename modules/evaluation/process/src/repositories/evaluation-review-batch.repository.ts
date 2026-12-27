import type { ReviewBatchItem, ReviewOutcome } from "@langwatch/evaluation-contract";

/** What one person said about one result of a batch. */
export type StoredReview = Readonly<{
  outcome: ReviewOutcome;
  userId: string;
  /** The correction's annotation; null when they agreed. */
  annotationId: string | null;
  /** Epoch milliseconds. */
  at: number;
}>;

/** A review batch as stored. */
export type ReviewBatchRecord = Readonly<{
  id: string;
  projectId: string;
  monitorId: string;
  evaluatorVersion: number | null;
  items: readonly ReviewBatchItem[];
  /** By evaluation id. */
  reviews: Readonly<Record<string, StoredReview>>;
  createdById: string;
  createdAtMs: number;
  closedAtMs: number | null;
}>;

export type NewReviewBatch = Omit<ReviewBatchRecord, "id" | "reviews" | "closedAtMs">;

/**
 * What became of a review: recorded, left out because another person's correction stays, or
 * left out because the batch is closed or gone.
 */
export type ReviewRecording = "recorded" | "corrected_already" | "closed";

/**
 * The review batches of online evaluations, one open per evaluation at most (ADR-283).
 * Spec: modules/evaluation/specs/online-evaluation-review.feature
 */
export interface EvaluationReviewBatchRepository {
  /** Opens a batch; false when the evaluation already has one open, and nothing is written. */
  open(input: NewReviewBatch): Promise<boolean>;
  findById(input: { projectId: string; id: string }): Promise<ReviewBatchRecord[]>;
  findOpen(input: { projectId: string; monitorId: string }): Promise<ReviewBatchRecord[]>;
  /** The finished batches, newest first. */
  findClosed(input: {
    projectId: string;
    monitorId: string;
    limit: number;
  }): Promise<ReviewBatchRecord[]>;
  /**
   * Records one review while the batch is open, keeping every other one. An agreement replaces a
   * correction by the same person alone.
   */
  recordReview(input: {
    projectId: string;
    id: string;
    evaluationId: string;
    review: StoredReview;
  }): Promise<ReviewRecording>;
  /** Finishes an open batch; a finished one keeps the moment it finished. */
  close(input: { projectId: string; id: string; nowMs: number }): Promise<void>;
}
