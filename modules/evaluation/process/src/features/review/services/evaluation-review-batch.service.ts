/**
 * The Review tab of an online evaluation: batches of recent results people agree with or correct,
 * and the number that says how often the judge agrees with them (ADR-281).
 * @see modules/evaluation/specs/online-evaluation-review.feature
 */
import {
  OnlineEvaluationsEditorNotEnabledError,
  REVIEW_BATCH_DAYS,
  REVIEW_BATCH_SIZE,
  ReviewBatchClosedError,
  ReviewBatchNotFoundError,
  ReviewBatchUnfinishedError,
  ReviewNoResultsError,
  type AgreeWithResultInput,
  type EvaluationReviews,
  type EvaluationReviewsInput,
  type ReviewBatch,
  type ReviewBatchInput,
  type ReviewBatchSummary,
  type ReviewCounts,
  type StartedReviewBatch,
} from "@langwatch/evaluation-contract";
import {
  JUDGE_EXAMPLES_MAX,
  judgeExamplesOf,
  type EvaluatorApi,
} from "@langwatch/evaluator-contract";
import type { MonitorApi, MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { type Instant, nowInstant } from "@langwatch/time";
import { canReadCapturedContent, type TraceApi } from "@langwatch/trace-contract";
import type { UserApi } from "@langwatch/user-contract";

import type {
  EvaluationReviewBatchRepository,
  ReviewBatchRecord,
} from "../../../repositories/evaluation-review-batch.repository.ts";
import type { OnlineEvaluationResultsRepository } from "../../../repositories/online-evaluation-results.repository.ts";
import { countsLatestPerConversation } from "../../../rules/evaluation-conversation.rules.ts";
import { reviewCountsOf, reviewedJudgeOf } from "../../../rules/evaluation-review.rules.ts";
import type { EvaluationEditorFlagService } from "../../execution/services/evaluation-editor-flag.service.ts";

const DAY_MS = 86_400_000;
/** The finished batches the tab lists. */
const FINISHED_BATCHES_SHOWN = 10;

type By = Readonly<{ id: string }>;
type Names = ReadonlyMap<string, string>;

type EvaluationReviewBatchDeps = Readonly<{
  batches: EvaluationReviewBatchRepository;
  results: Pick<OnlineEvaluationResultsRepository, "findReviewSample">;
  monitors: Pick<MonitorApi, "getById">;
  evaluators: Pick<EvaluatorApi, "atLabelOrLatest">;
  users: Pick<UserApi, "getProfiles">;
  traces: Pick<TraceApi, "resolveViewerProtections">;
  editorFlag: Pick<EvaluationEditorFlagService, "isOnStrictly">;
  now?: () => Instant;
}>;

export class EvaluationReviewBatchService {
  static create(deps: EvaluationReviewBatchDeps): EvaluationReviewBatchService {
    return new EvaluationReviewBatchService(deps);
  }

  private constructor(private readonly deps: EvaluationReviewBatchDeps) {}

  async getReviews(
    { projectId, monitorId }: EvaluationReviewsInput,
    by: By,
  ): Promise<EvaluationReviews> {
    await this.assertEditorOn(projectId);
    const monitor = await this.deps.monitors.getById({ projectId, id: monitorId });
    const judge = reviewedJudgeOf(monitor.evaluator);
    const [[open], finished, protections] = await Promise.all([
      this.deps.batches.findOpen({ projectId, monitorId }),
      this.deps.batches.findClosed({ projectId, monitorId, limit: FINISHED_BATCHES_SHOWN }),
      this.deps.traces.resolveViewerProtections({ projectId, userId: by.id }),
    ]);
    const names = await this.namesIn([...(open ? [open] : []), ...finished]);
    const examples = judge.kind === "judge" ? judgeExamplesOf(judge.engine) : [];
    const readsContent = canReadCapturedContent(protections);
    return {
      learns: judge.kind === "judge",
      examples: readsContent ? examples : examples.map((it) => ({ ...it, variables: {} })),
      maxExamples: JUDGE_EXAMPLES_MAX,
      openBatch: open ? batchOf({ record: open, names }) : null,
      finishedBatches: finished.map((record) => summaryOf({ record, names })),
    };
  }

  /** Two people starting one at the same moment share the batch that was written first. */
  async startBatch(input: EvaluationReviewsInput, by: By): Promise<StartedReviewBatch> {
    const { projectId, monitorId } = input;
    await this.assertEditorOn(projectId);
    const monitor = await this.deps.monitors.getById({ projectId, id: monitorId });
    const [open] = await this.deps.batches.findOpen(input);
    if (open) return startedOf(open);

    const evaluatorVersion = await this.versionOf(monitor);
    const nowMs = this.nowMs();
    const items = await this.deps.results.findReviewSample({
      tenantId: projectId,
      monitorId,
      startMs: nowMs - REVIEW_BATCH_DAYS * DAY_MS,
      endMs: nowMs + 1,
      limit: REVIEW_BATCH_SIZE,
      byConversation: countsLatestPerConversation(monitor),
      version: evaluatorVersion,
      seed: String(nowMs),
    });
    if (items.length === 0) throw new ReviewNoResultsError(monitorId);
    await this.deps.batches.open({
      projectId,
      monitorId,
      evaluatorVersion,
      items,
      createdById: by.id,
      createdAtMs: nowMs,
    });
    const [started] = await this.deps.batches.findOpen(input);
    if (!started) throw new ReviewNoResultsError(monitorId);
    return startedOf(started);
  }

  async agree(
    { projectId, batchId, evaluationId }: AgreeWithResultInput,
    by: By,
  ): Promise<ReviewCounts> {
    await this.assertEditorOn(projectId);
    const batch = await this.openBatch({ projectId, batchId });
    if (!holds({ batch, evaluationId })) throw new ReviewBatchNotFoundError(batchId);
    await this.deps.batches.recordReview({
      projectId,
      id: batchId,
      evaluationId,
      review: { outcome: "agreed", userId: by.id, annotationId: null, at: this.nowMs() },
    });
    return this.countsOf({ projectId, batchId });
  }

  async finishBatch({ projectId, batchId }: ReviewBatchInput): Promise<ReviewCounts> {
    await this.assertEditorOn(projectId);
    const counts = reviewCountsOf(await this.openBatch({ projectId, batchId }));
    const { reviewed, required } = counts;
    if (reviewed < required) {
      throw new ReviewBatchUnfinishedError({ required, remaining: required - reviewed });
    }
    await this.deps.batches.close({ projectId, id: batchId, nowMs: this.nowMs() });
    return this.countsOf({ projectId, batchId });
  }

  /** Marks a corrected result as reviewed where the evaluation's open batch holds it. */
  async recordCorrection({
    projectId,
    monitorId,
    evaluationId,
    annotationId,
    by,
  }: {
    projectId: string;
    monitorId: string;
    evaluationId: string;
    annotationId: string;
    by: By;
  }): Promise<void> {
    const [batch] = await this.deps.batches.findOpen({ projectId, monitorId });
    if (!batch || !holds({ batch, evaluationId })) return;
    await this.deps.batches.recordReview({
      projectId,
      id: batch.id,
      evaluationId,
      review: { outcome: "corrected", userId: by.id, annotationId, at: this.nowMs() },
    });
  }

  private async openBatch({ projectId, batchId }: ReviewBatchInput): Promise<ReviewBatchRecord> {
    const [batch] = await this.deps.batches.findById({ projectId, id: batchId });
    if (!batch) throw new ReviewBatchNotFoundError(batchId);
    if (batch.closedAtMs !== null) throw new ReviewBatchClosedError(batchId);
    return batch;
  }

  private async countsOf({ projectId, batchId }: ReviewBatchInput): Promise<ReviewCounts> {
    const [batch] = await this.deps.batches.findById({ projectId, id: batchId });
    if (!batch) throw new ReviewBatchNotFoundError(batchId);
    return reviewCountsOf(batch);
  }

  /** The evaluator version the online evaluation runs now. */
  private async versionOf(monitor: MonitorWithEvaluator): Promise<number | null> {
    if (!monitor.evaluator) return null;
    const { version } = await this.deps.evaluators.atLabelOrLatest({
      evaluator: monitor.evaluator,
      label: monitor.evaluatorLabel ?? null,
    });
    return version ?? null;
  }

  private async namesIn(batches: readonly ReviewBatchRecord[]): Promise<Names> {
    const userIds = [...new Set(batches.flatMap(peopleIn))];
    if (userIds.length === 0) return new Map();
    const profiles = await this.deps.users.getProfiles({ userIds });
    return new Map(profiles.flatMap(({ id, name }) => (name ? [[id, name] as const] : [])));
  }

  private async assertEditorOn(projectId: string): Promise<void> {
    if (!(await this.deps.editorFlag.isOnStrictly(projectId))) {
      throw new OnlineEvaluationsEditorNotEnabledError();
    }
  }

  private nowMs(): number {
    return (this.deps.now?.() ?? nowInstant()).epochMilliseconds;
  }
}

function holds({
  batch,
  evaluationId,
}: {
  batch: ReviewBatchRecord;
  evaluationId: string;
}): boolean {
  return batch.items.some((item) => item.evaluationId === evaluationId);
}

function startedOf({ id, items }: ReviewBatchRecord): StartedReviewBatch {
  return { batchId: id, size: items.length };
}

/** The one who started it, then everyone who reviewed. */
function peopleIn({ createdById, reviews }: ReviewBatchRecord): string[] {
  return [...new Set([createdById, ...Object.values(reviews).map(({ userId }) => userId)])];
}

function summaryOf({
  record,
  names,
}: {
  record: ReviewBatchRecord;
  names: Names;
}): ReviewBatchSummary {
  return {
    id: record.id,
    evaluatorVersion: record.evaluatorVersion,
    createdAt: record.createdAtMs,
    closedAt: record.closedAtMs,
    people: peopleIn(record).flatMap((id) => names.get(id) ?? []),
    ...reviewCountsOf(record),
  };
}

function batchOf({ record, names }: { record: ReviewBatchRecord; names: Names }): ReviewBatch {
  return {
    ...summaryOf({ record, names }),
    items: record.items.map((item) => {
      const review = record.reviews[item.evaluationId];
      const by = review ? (names.get(review.userId) ?? null) : null;
      return { ...item, review: review ? { outcome: review.outcome, by } : null };
    }),
  };
}
