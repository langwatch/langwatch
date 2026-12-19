import type { EvaluationApi } from "@langwatch/evaluation-contract";
import { TOPIC_CLUSTERING_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";
import type { TraceApi, TraceTopicLabelledTrace } from "@langwatch/trace-contract";

import type { TopicClusteringSeedTopicRow } from "../repositories/topic-clustering.repository.ts";
import {
  TOPIC_MOVE_BACKFILL_PAGE,
  TOPIC_MOVE_BACKFILL_PAGES_PER_PASS,
  topicBackfillEvaluationId,
  topicMoveBackfillWindow,
  topicMoveFirstWindowStartMs,
  topicLabelOf,
  type TopicMoveBackfillCheckpoint,
  type TopicMoveBackfillWindow,
} from "../rules/topic-move.rules.ts";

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

type BackfillPosition = { window: TopicMoveBackfillWindow; after?: [number, string] };

/**
 * What saving a position did: saved; refused, with the window and position another pass saved,
 * which this pass adopts; or refused because the move is no longer this pass's to continue.
 */
export type TopicMoveBackfillSave =
  | Readonly<{ kind: "saved" }>
  | Readonly<{ kind: "adopted"; position: BackfillPosition }>
  | Readonly<{ kind: "superseded" }>;

export type TopicMoveBackfillInput = Readonly<{
  projectId: string;
  monitorId: string;
  evaluatorName: string;
  topics: readonly TopicClusteringSeedTopicRow[];
  resumeFrom: TopicMoveBackfillCheckpoint;
  /** Saves the window and position on the version this pass last read. */
  onPage: (position: BackfillPosition) => Promise<TopicMoveBackfillSave>;
  /** Whether the evaluation is still the move's, asked before each page. */
  isLive: () => Promise<boolean>;
  signal?: AbortSignal;
  waitForRoom?: () => Promise<void>;
}>;

/** The window being read and the last trace sent, moved by each page and by adoption. */
type Cursor = { window: TopicMoveBackfillWindow; after: [number, string] | undefined };

/** Saves the cursor, or moves it to the one another pass saved; false when the pass must stop. */
async function savePosition({
  onPage,
  at,
}: {
  onPage: TopicMoveBackfillInput["onPage"];
  at: Cursor;
}): Promise<boolean> {
  const result = await onPage({ window: at.window, ...(at.after ? { after: at.after } : {}) });
  if (result.kind === "superseded") return false;
  if (result.kind === "adopted") {
    at.window = result.position.window;
    at.after = result.position.after;
  }
  return true;
}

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

  async run(input: TopicMoveBackfillInput): Promise<TopicMoveBackfillReport> {
    const { resumeFrom, projectId } = input;
    // The mark saves the window; a row without one gets it here, ending before any live window.
    const at: Cursor = {
      window:
        resumeFrom.window ??
        topicMoveBackfillWindow({
          beforeMs: topicMoveFirstWindowStartMs({ projectId, createdAtMs: this.deps.now() }),
        }),
      after: resumeFrom.after,
    };
    // The window is saved before the first result, so a retry reads the same 30 days
    if (!resumeFrom.window && !(await savePosition({ onPage: input.onPage, at }))) {
      return { sent: 0, skipped: 0, ...STOPPED, superseded: true };
    }
    return this.sendPages({ input, at });
  }

  /** The pages from the cursor on, up to the pass's budget, saving the position after each. */
  private async sendPages({
    input,
    at,
  }: {
    input: TopicMoveBackfillInput;
    at: Cursor;
  }): Promise<TopicMoveBackfillReport> {
    const { projectId, monitorId, evaluatorName, signal } = input;
    const byId = new Map(input.topics.map((topic) => [topic.id, topic]));
    let sent = 0;
    let skipped = 0;
    for (let pageIndex = 0; pageIndex < TOPIC_MOVE_BACKFILL_PAGES_PER_PASS; pageIndex++) {
      if (signal?.aborted) return { sent, skipped, ...STOPPED, aborted: true };
      if (!(await input.isLive())) return { sent, skipped, ...STOPPED, evaluationGone: true };
      const page = await this.deps.traces.readTopicAssignmentPage({
        projectId,
        occurredSinceMs: at.window.sinceMs,
        occurredBeforeMs: at.window.beforeMs,
        ...(at.after ? { after: at.after } : {}),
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
      at.after = page.next;
      if (!(await savePosition({ onPage: input.onPage, at }))) {
        return { sent, skipped, ...STOPPED, superseded: true };
      }
      await input.waitForRoom?.();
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
