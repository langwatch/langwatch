import type { ResultFeedbackVerdict } from "@langwatch/experiment-contract";

/** One person's stored verdict on one output; times are epoch milliseconds. */
export type ResultFeedbackRow = Readonly<{
  id: string;
  projectId: string;
  experimentId: string;
  resultKey: string;
  runId: string;
  rowIndex: number;
  targetId: string;
  traceId: string | null;
  userId: string | null;
  verdict: ResultFeedbackVerdict;
  comment: string | null;
  category: string | null;
  createdAt: number;
  updatedAt: number;
}>;

/** A write; a missing `comment` or `category` keeps the stored one; null or text replaces it. */
export type ResultFeedbackWrite = Omit<
  ResultFeedbackRow,
  "createdAt" | "updatedAt" | "comment" | "category"
> &
  Readonly<{ userId: string; comment?: string | null; category?: string | null }>;

/** People's verdicts on stored outputs, one per person per output. */
export abstract class ExperimentResultFeedbackRepository {
  /** Creates the author's verdict on this output, or changes it; the stored id is kept. */
  abstract upsert(input: ResultFeedbackWrite): Promise<ResultFeedbackRow>;
  /** Deletes the verdict only when this person wrote it; false when there was none to delete. */
  abstract removeOwn(input: {
    projectId: string;
    experimentId: string;
    id: string;
    userId: string;
  }): Promise<boolean>;
  /** Whether this verdict exists in this experiment and this person wrote it. */
  abstract hasOwn(input: {
    projectId: string;
    experimentId: string;
    id: string;
    userId: string;
  }): Promise<boolean>;
  /** The experiment's newest verdicts first, at most `limit`. */
  abstract findOfExperiment(input: {
    projectId: string;
    experimentId: string;
    limit: number;
  }): Promise<ResultFeedbackRow[]>;
  /** Deletes every verdict given on these traces (ADR-217). */
  abstract deleteOfTraces(input: { projectId: string; traceIds: readonly string[] }): Promise<void>;
  /** Deletes every verdict given in this project. */
  abstract deleteOfProject(input: { projectId: string }): Promise<void>;
  /** Takes this person's name off their verdicts in every project; the verdicts stay. */
  abstract forgetAuthor(input: { userId: string }): Promise<void>;
}
