import type { EvaluationApi } from "@langwatch/evaluation-contract";
import { TOPIC_CLUSTERING_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";
import type { TraceApi, TraceTopicLabelledTrace } from "@langwatch/trace-contract";

import type { TopicClusteringSeedTopicRow } from "../repositories/topic-clustering.repository.ts";
import {
  TOPIC_MOVE_BACKFILL_DAYS,
  TOPIC_MOVE_BACKFILL_PAGE,
  TOPIC_MOVE_BACKFILL_PAGES_PER_PASS,
  topicBackfillEvaluationId,
  topicLabelOf,
  type TopicMoveBackfillCheckpoint,
  type TopicMoveBackfillWindow,
} from "../rules/topic-move.rules.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Results sent at once inside a page. */
const SEND_CONCURRENCY = 50;

type TopicMoveBackfillDeps = Readonly<{
  traces: Pick<TraceApi, "readTopicAssignmentPage">;
  evaluations: Pick<EvaluationApi, "reportEvaluation">;
  now: () => number;
}>;

export type TopicMoveBackfillReport = Readonly<{
  sent: number;
  skipped: number;
  /** Stopped before the last page (its signal or the page budget); the saved position resumes. */
  aborted: boolean;
  /** The evaluation was deleted or changed during the backfill, which then stopped. */
  evaluationGone: boolean;
  /** Another pass saved or finished the move first, so this one stopped sending. */
  superseded: boolean;
}>;

const STOPPED = { aborted: false, evaluationGone: false, superseded: false } as const;

/**
 * Writes the last 30 days of a project's topic-labelled traces as backfill results of the topic
 * clustering evaluation, newest first, a page at a time, saving the window and position after each
 * page. A result's id is fixed by its trace, so a page sent twice records it once. ADR-266.
 * @see modules/topic/specs/topic-move-to-evaluation.feature
 */
export class TopicMoveBackfillService {
  static create(deps: TopicMoveBackfillDeps): TopicMoveBackfillService {
    return new TopicMoveBackfillService(deps);
  }

  private constructor(private readonly deps: TopicMoveBackfillDeps) {}

  async run({
    projectId,
    monitorId,
    evaluatorName,
    topics,
    resumeFrom,
    onPage,
    isLive,
    signal,
    waitForRoom,
  }: {
    projectId: string;
    monitorId: string;
    evaluatorName: string;
    topics: readonly TopicClusteringSeedTopicRow[];
    resumeFrom: TopicMoveBackfillCheckpoint;
    /** Saves the position; false when the move's row no longer takes this pass's writes. */
    onPage: (checkpoint: {
      window: TopicMoveBackfillWindow;
      after?: [number, string];
    }) => Promise<boolean>;
    /** Whether the evaluation is still the move's, asked before each page. */
    isLive: () => Promise<boolean>;
    signal?: AbortSignal;
    waitForRoom?: () => Promise<void>;
  }): Promise<TopicMoveBackfillReport> {
    const byId = new Map(topics.map((topic) => [topic.id, topic]));
    const now = this.deps.now();
    const window = resumeFrom.window ?? {
      sinceMs: now - TOPIC_MOVE_BACKFILL_DAYS * DAY_MS,
      beforeMs: now,
    };
    let cursor = resumeFrom.after;
    let sent = 0;
    let skipped = 0;
    // The window is saved before the first result, so a retry reads the same 30 days
    const windowSaved =
      resumeFrom.window !== undefined ||
      (await onPage({ window, ...(cursor ? { after: cursor } : {}) }));
    if (!windowSaved) return { sent, skipped, ...STOPPED, superseded: true };
    for (let pageIndex = 0; pageIndex < TOPIC_MOVE_BACKFILL_PAGES_PER_PASS; pageIndex++) {
      if (signal?.aborted) return { sent, skipped, ...STOPPED, aborted: true };
      if (!(await isLive())) return { sent, skipped, ...STOPPED, evaluationGone: true };
      const page = await this.deps.traces.readTopicAssignmentPage({
        projectId,
        occurredSinceMs: window.sinceMs,
        occurredBeforeMs: window.beforeMs,
        ...(cursor ? { after: cursor } : {}),
        limit: TOPIC_MOVE_BACKFILL_PAGE,
      });
      const counts = await this.sendPage({
        projectId,
        monitorId,
        evaluatorName,
        byId,
        assignments: page.assignments,
      });
      skipped += counts.skipped;
      sent += counts.sent;
      if (!page.next) return { sent, skipped, ...STOPPED };
      cursor = page.next;
      if (!(await onPage({ window, after: cursor }))) {
        return { sent, skipped, ...STOPPED, superseded: true };
      }
      await waitForRoom?.();
    }
    return { sent, skipped, ...STOPPED, aborted: true };
  }

  /** One page's labelled traces as results, a bounded number at once; the rest are skipped. */
  private async sendPage({
    projectId,
    monitorId,
    evaluatorName,
    byId,
    assignments,
  }: {
    projectId: string;
    monitorId: string;
    evaluatorName: string;
    byId: ReadonlyMap<string, TopicClusteringSeedTopicRow>;
    assignments: readonly TraceTopicLabelledTrace[];
  }): Promise<{ sent: number; skipped: number }> {
    const labelled = assignments.flatMap((trace) => {
      const label = topicLabelOf({ topicId: trace.topicId, topics: byId });
      return label.kind === "labelled" ? [{ ...trace, label: label.label }] : [];
    });
    for (let start = 0; start < labelled.length; start += SEND_CONCURRENCY) {
      await Promise.all(
        labelled.slice(start, start + SEND_CONCURRENCY).map((trace) =>
          this.deps.evaluations.reportEvaluation({
            tenantId: projectId,
            evaluationId: topicBackfillEvaluationId({ monitorId, traceId: trace.traceId }),
            evaluatorId: monitorId,
            evaluatorType: TOPIC_CLUSTERING_EVALUATOR_TYPE,
            evaluatorName,
            traceId: trace.traceId,
            status: "processed",
            label: trace.label,
            origin: "backfill",
            conversationId: trace.conversationId,
            occurredAt: trace.occurredAtMs,
          }),
        ),
      );
    }
    return { sent: labelled.length, skipped: assignments.length - labelled.length };
  }
}
