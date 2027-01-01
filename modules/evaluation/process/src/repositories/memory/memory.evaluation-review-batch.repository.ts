import { generate } from "@langwatch/ksuid";

import type {
  EvaluationReviewBatchRepository,
  NewReviewBatch,
  ReviewBatchRecord,
  ReviewRecording,
  StoredReview,
} from "../evaluation-review-batch.repository.ts";

/** The review batches in memory, for tests. */
export class MemoryEvaluationReviewBatchRepository implements EvaluationReviewBatchRepository {
  readonly #rows = new Map<string, ReviewBatchRecord>();

  static create(): MemoryEvaluationReviewBatchRepository {
    return new MemoryEvaluationReviewBatchRepository();
  }

  async open(input: NewReviewBatch): Promise<boolean> {
    if (this.openOf(input).length > 0) return false;
    const id = generate("reviewbatch").toString();
    this.#rows.set(id, { ...structuredClone(input), id, reviews: {}, closedAtMs: null });
    return true;
  }

  async findById({
    projectId,
    id,
  }: {
    projectId: string;
    id: string;
  }): Promise<ReviewBatchRecord[]> {
    return this.rowsOf({ projectId }).filter((row) => row.id === id);
  }

  async findOpen(input: { projectId: string; monitorId: string }): Promise<ReviewBatchRecord[]> {
    return this.openOf(input);
  }

  async findClosed({
    projectId,
    monitorId,
    limit,
  }: {
    projectId: string;
    monitorId: string;
    limit: number;
  }): Promise<ReviewBatchRecord[]> {
    return this.rowsOf({ projectId })
      .filter((row) => row.monitorId === monitorId && row.closedAtMs !== null)
      .toSorted((left, right) => (right.closedAtMs ?? 0) - (left.closedAtMs ?? 0))
      .slice(0, limit);
  }

  async recordReview({
    projectId,
    id,
    evaluationId,
    review,
  }: {
    projectId: string;
    id: string;
    evaluationId: string;
    review: StoredReview;
  }): Promise<ReviewRecording> {
    const row = this.rowsOf({ projectId }).find((candidate) => candidate.id === id);
    if (!row || row.closedAtMs !== null) return "closed";
    const held = row.reviews[evaluationId];
    const isAnothers = held?.outcome === "corrected" && held.userId !== review.userId;
    if (isAnothers && review.outcome === "agreed") return "corrected_already";
    this.#rows.set(id, { ...row, reviews: { ...row.reviews, [evaluationId]: review } });
    return "recorded";
  }

  async close({
    projectId,
    id,
    nowMs,
  }: {
    projectId: string;
    id: string;
    nowMs: number;
  }): Promise<void> {
    const row = this.rowsOf({ projectId }).find((candidate) => candidate.id === id);
    if (row && row.closedAtMs === null) this.#rows.set(id, { ...row, closedAtMs: nowMs });
  }

  // Read without awaiting, so a write sees what it checked, as one SQL statement does.
  private openOf({ projectId, monitorId }: { projectId: string; monitorId: string }) {
    return this.rowsOf({ projectId }).filter(
      (row) => row.monitorId === monitorId && row.closedAtMs === null,
    );
  }

  private rowsOf({ projectId }: { projectId: string }): ReviewBatchRecord[] {
    return [...this.#rows.values()].filter((row) => row.projectId === projectId);
  }
}
