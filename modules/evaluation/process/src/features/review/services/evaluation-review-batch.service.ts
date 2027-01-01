/**
 * The Review tab of an online evaluation: batches of recent results people agree with or correct,
 * and the number that says how often the judge agrees with them (ADR-283).
 * @see modules/evaluation/specs/online-evaluation-review.feature
 */
import type { AnnotationApi } from "@langwatch/annotation-contract";
import {
  OnlineEvaluationsEditorNotEnabledError,
  REVIEW_BATCH_DAYS,
  REVIEW_BATCH_SIZE,
  ReviewBatchClosedError,
  ReviewBatchNotFoundError,
  ReviewBatchUnfinishedError,
  ReviewCorrectionChangedError,
  ReviewNoResultsError,
  type AgreeWithResultInput,
  type EvaluationReviews,
  type EvaluationReviewsInput,
  type ReviewBatch,
  type ReviewBatchInput,
  type ReviewBatchItem,
  type ReviewBatchSummary,
  type ReviewCounts,
  type StartedReviewBatch,
} from "@langwatch/evaluation-contract";
import {
  JUDGE_EXAMPLES_MAX,
  judgeExamplesOf,
  type EvaluatorApi,
} from "@langwatch/evaluator-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import { type Instant, nowInstant } from "@langwatch/time";
import { canReadEvaluationContent, type TraceApi } from "@langwatch/trace-contract";
import type { UserApi } from "@langwatch/user-contract";

import type { EvaluationBatchWindowRepository } from "../../../repositories/evaluation-batch-window.repository.ts";
import type {
  EvaluationReviewBatchRepository,
  ReviewBatchRecord,
} from "../../../repositories/evaluation-review-batch.repository.ts";
import type { OnlineEvaluationResultsRepository } from "../../../repositories/online-evaluation-results.repository.ts";
import { batchItemsFieldOf } from "../../../rules/evaluation-batch-item.rules.ts";
import { countsLatestPerConversation } from "../../../rules/evaluation-conversation.rules.ts";
import { correctionsBy, reviewCountsOf } from "../../../rules/evaluation-review.rules.ts";
import type { EvaluationService } from "../../../services/evaluation.service.ts";
import type { EvaluationEditorFlagService } from "../../execution/services/evaluation-editor-flag.service.ts";
import type { EvaluationExampleFollowService } from "./evaluation-example-follow.service.ts";
import { ReviewedEvaluatorService } from "./reviewed-evaluator.service.ts";

const logger = createLogger("langwatch:evaluation:review");

const DAY_MS = 86_400_000;
/** The finished batches the tab lists. */
const FINISHED_BATCHES_SHOWN = 10;

type By = Readonly<{ id: string }>;
type Names = ReadonlyMap<string, string>;
type GoneIds = ReadonlySet<string>;

type EvaluationReviewBatchDeps = Readonly<{
  batches: EvaluationReviewBatchRepository;
  results: Pick<OnlineEvaluationResultsRepository, "findReviewSample">;
  /** Which results of a batch still exist: a trace can be deleted or pass its retention. */
  runs: Pick<EvaluationService, "findRunsOfTraces">;
  /** Which batch windows count conversations, so an item judged again there is sampled once. */
  windows: Pick<EvaluationBatchWindowRepository, "findUnits">;
  monitors: Pick<MonitorApi, "getById">;
  evaluators: Pick<EvaluatorApi, "getById" | "atLabelOrLatest">;
  users: Pick<UserApi, "getProfiles">;
  traces: Pick<TraceApi, "resolveViewerProtections">;
  annotations: Pick<AnnotationApi, "list" | "delete">;
  examples: Pick<EvaluationExampleFollowService, "followAtOnce">;
  editorFlag: Pick<EvaluationEditorFlagService, "isOnStrictly">;
  now?: () => Instant;
}>;

export class EvaluationReviewBatchService {
  static create(deps: EvaluationReviewBatchDeps): EvaluationReviewBatchService {
    return new EvaluationReviewBatchService(deps);
  }

  private readonly reviewed: ReviewedEvaluatorService;

  private constructor(private readonly deps: EvaluationReviewBatchDeps) {
    this.reviewed = ReviewedEvaluatorService.create({ evaluators: deps.evaluators });
  }

  async getReviews(
    { projectId, monitorId }: EvaluationReviewsInput,
    by: By,
  ): Promise<EvaluationReviews> {
    await this.assertEditorOn(projectId);
    const monitor = await this.deps.monitors.getById({ projectId, id: monitorId });
    const [standing, [open], finished, protections] = await Promise.all([
      this.reviewed.standingOf(monitor),
      this.deps.batches.findOpen({ projectId, monitorId }),
      this.deps.batches.findClosed({ projectId, monitorId, limit: FINISHED_BATCHES_SHOWN }),
      this.deps.traces.resolveViewerProtections({ projectId, userId: by.id }),
    ]);
    const { latestJudge: judge, latestVersion: examplesVersion, runningVersion } = standing;
    const [names, goneIds] = await Promise.all([
      this.namesIn([...(open ? [open] : []), ...finished]),
      open ? this.goneWhereReadable({ projectId, batch: open }) : NONE_GONE,
    ]);
    const examples = judge.kind === "judge" ? judgeExamplesOf(judge.engine) : [];
    const readsContent = canReadEvaluationContent(protections);
    return {
      learns: judge.kind === "judge",
      examples: readsContent ? examples : examples.map((it) => ({ ...it, variables: {} })),
      examplesVersion,
      runningVersion,
      heldOnLabel: runningVersion === examplesVersion ? null : (monitor.evaluatorLabel ?? null),
      maxExamples: JUDGE_EXAMPLES_MAX,
      openBatch: open ? batchOf({ record: open, names, by, goneIds }) : null,
      // One finished without a review, as all its results were gone, has no number to show.
      finishedBatches: finished
        .filter(({ reviews }) => Object.keys(reviews).length > 0)
        .map((record) => summaryOf({ record, names })),
    };
  }

  /** Two people starting one at the same moment share the batch that was written first. */
  async startBatch(input: EvaluationReviewsInput, by: By): Promise<StartedReviewBatch> {
    const { projectId, monitorId } = input;
    await this.assertEditorOn(projectId);
    const monitor = await this.deps.monitors.getById({ projectId, id: monitorId });
    const [open] = await this.deps.batches.findOpen(input);
    if (open) return startedOf(open);

    const { runningVersion: evaluatorVersion } = await this.reviewed.standingOf(monitor);
    const nowMs = this.nowMs();
    const [startMs, endMs] = [nowMs - REVIEW_BATCH_DAYS * DAY_MS, nowMs + 1];
    const windows = await this.deps.windows.findUnits({
      projectId,
      monitorIds: [monitorId],
      afterMs: startMs,
      untilMs: endMs,
    });
    const items = await this.deps.results.findReviewSample({
      tenantId: projectId,
      monitorId,
      startMs,
      endMs,
      limit: REVIEW_BATCH_SIZE,
      byConversation: countsLatestPerConversation(monitor),
      ...batchItemsFieldOf(windows),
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

  /**
   * Agreeing deletes the person's own correction. While another person's stands, the result counts
   * as corrected, by them. Corrections other than those the page showed refuse it.
   */
  async agree(input: AgreeWithResultInput, by: By): Promise<ReviewCounts> {
    const { projectId, batchId, evaluationId, ownCorrectionId, otherCorrectionId } = input;
    await this.assertEditorOn(projectId);
    const batch = await this.openBatch({ projectId, batchId });
    const item = batch.items.find((held) => held.evaluationId === evaluationId);
    if (!item) throw new ReviewBatchNotFoundError(batchId);
    const {
      own: [own, ...moreOwn],
      others: [other],
    } = await this.correctionsOf({ projectId, item, by });
    const isAsShown =
      moreOwn.length === 0 &&
      (own?.id ?? null) === ownCorrectionId &&
      (other?.id ?? null) === otherCorrectionId;
    if (!isAsShown) throw new ReviewCorrectionChangedError(evaluationId);
    const at = this.nowMs();
    const recording = await this.deps.batches.recordReview({
      projectId,
      id: batchId,
      evaluationId,
      review: other
        ? { outcome: "corrected", userId: other.userId, annotationId: other.id, at }
        : { outcome: "agreed", userId: by.id, annotationId: null, at },
    });
    if (recording === "closed") throw new ReviewBatchClosedError(batchId);
    if (own && recording === "recorded") {
      await this.dropCorrection({ projectId, annotationId: own.id });
    }
    return this.countsOf({ projectId, batchId });
  }

  async finishBatch({ projectId, batchId }: ReviewBatchInput): Promise<ReviewCounts> {
    await this.assertEditorOn(projectId);
    const batch = await this.openBatch({ projectId, batchId });
    const waited = reviewCountsOf(batch);
    const goneIds =
      waited.reviewed < waited.required ? await this.goneIn({ projectId, batch }) : NONE_GONE;
    const { reviewed, required } = reviewCountsOf({ ...batch, goneIds });
    if (reviewed < required) {
      throw new ReviewBatchUnfinishedError({ required, remaining: required - reviewed });
    }
    await this.deps.batches.close({ projectId, id: batchId, nowMs: this.nowMs() });
    return this.countsOf({ projectId, batchId, goneIds });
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

  /** The unreviewed results that no longer exist; a read that fails throws, and says neither. */
  private async goneIn({
    projectId,
    batch: { items, reviews },
  }: {
    projectId: string;
    batch: ReviewBatchRecord;
  }): Promise<GoneIds> {
    const waiting = items.filter(({ evaluationId }) => !reviews[evaluationId]);
    const runs = await this.deps.runs.findRunsOfTraces({
      tenantId: projectId,
      traceIds: [...new Set(waiting.map(({ traceId }) => traceId))],
      withInputs: false,
    });
    const kept = new Set(runs.map(({ evaluationId }) => evaluationId));
    return new Set(waiting.map((item) => item.evaluationId).filter((id) => !kept.has(id)));
  }

  /** For showing a batch: where the results cannot be read now, none is called gone. */
  private async goneWhereReadable(input: {
    projectId: string;
    batch: ReviewBatchRecord;
  }): Promise<GoneIds> {
    try {
      return await this.goneIn(input);
    } catch (error) {
      const { projectId, batch } = input;
      logger.warn({ projectId, batchId: batch.id, error }, "A batch's results could not be read");
      return NONE_GONE;
    }
  }

  private async correctionsOf({
    projectId,
    item: { traceId, evaluationId },
    by,
  }: {
    projectId: string;
    item: ReviewBatchItem;
    by: By;
  }): Promise<ReturnType<typeof correctionsBy>> {
    const annotations = await this.deps.annotations.list({
      projectId,
      traceIds: [traceId],
      anchor: "all",
    });
    return correctionsBy({ annotations, evaluationId, userId: by.id });
  }

  /** The person agrees now, so their correction of the result goes, and its example with it. */
  private async dropCorrection(input: { projectId: string; annotationId: string }): Promise<void> {
    await this.deps.annotations.delete({ id: input.annotationId, projectId: input.projectId });
    await this.deps.examples.followAtOnce(input);
  }

  private async openBatch({ projectId, batchId }: ReviewBatchInput): Promise<ReviewBatchRecord> {
    const [batch] = await this.deps.batches.findById({ projectId, id: batchId });
    if (!batch) throw new ReviewBatchNotFoundError(batchId);
    if (batch.closedAtMs !== null) throw new ReviewBatchClosedError(batchId);
    return batch;
  }

  private async countsOf({
    projectId,
    batchId,
    goneIds,
  }: ReviewBatchInput & { goneIds?: GoneIds }): Promise<ReviewCounts> {
    const [batch] = await this.deps.batches.findById({ projectId, id: batchId });
    if (!batch) throw new ReviewBatchNotFoundError(batchId);
    return reviewCountsOf({
      ...batch,
      goneIds: goneIds ?? (await this.goneWhereReadable({ projectId, batch })),
    });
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

const NONE_GONE: GoneIds = new Set();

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
  goneIds = NONE_GONE,
}: {
  record: ReviewBatchRecord;
  names: Names;
  goneIds?: GoneIds;
}): ReviewBatchSummary {
  return {
    id: record.id,
    evaluatorVersion: record.evaluatorVersion,
    createdAt: record.createdAtMs,
    closedAt: record.closedAtMs,
    people: peopleIn(record).flatMap((id) => names.get(id) ?? []),
    ...reviewCountsOf({ ...record, goneIds }),
  };
}

function batchOf({
  record,
  names,
  by: { id: callerId },
  goneIds,
}: {
  record: ReviewBatchRecord;
  names: Names;
  by: By;
  goneIds: GoneIds;
}): ReviewBatch {
  return {
    ...summaryOf({ record, names, goneIds }),
    items: record.items.map((item) => {
      const review = record.reviews[item.evaluationId];
      const isGone = goneIds.has(item.evaluationId);
      if (!review) return { ...item, review: null, isGone };
      const { outcome, userId } = review;
      const by = names.get(userId) ?? null;
      return { ...item, review: { outcome, by, isOwn: userId === callerId }, isGone };
    }),
  };
}
