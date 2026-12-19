/**
 * The move from the daily topic clustering to a topic clustering online evaluation: the
 * statement, the cap, which topics carry over, and the backfill's keys and labels. ADR-266.
 * @see modules/topic/specs/topic-move-to-evaluation.feature
 */
import { createHash } from "node:crypto";

import type { TopicClusteringSeedTopicRow } from "../repositories/topic-clustering.repository.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** How far back the move writes history, and reads the daily clustering's spend. */
export const TOPIC_MOVE_BACKFILL_DAYS = 30;
export const TOPIC_MOVE_SPEND_DAYS = 90;
export const TOPIC_MOVE_BACKFILL_PAGE = 500;
/** Pages one pass sends before it yields; the next pass resumes from the saved position. */
export const TOPIC_MOVE_BACKFILL_PAGES_PER_PASS = 200;

/** A daily cap never below this, so a project that spent little still clusters. */
export const TOPIC_MOVE_CAP_FLOOR_USD = 1;

/** The evaluation's name, which a member may change later. */
export const TOPIC_MOVE_EVALUATION_NAME = "Topics";

/** The slug of the evaluator the move creates, which finds it again on a re-run. */
export const TOPIC_MOVE_EVALUATOR_SLUG = "topics-from-daily-clustering";

export type TopicMoveLevel = "trace" | "conversation";

const PERIOD = {
  trace: "OccurredAt",
  conversation: "LastTraceAt",
} as const;

/** One item per trace with its input as the text, or one per conversation with its transcript. */
export function topicMoveStatement(level: TopicMoveLevel): string {
  const column = PERIOD[level];
  const select =
    level === "conversation"
      ? ["SELECT TraceId,", "  ConversationId,", "  conversation(ConversationId) AS conversation"]
      : ["SELECT TraceId,", "  CapturedInput AS input"];
  return [
    ...select,
    `FROM ${level === "conversation" ? "conversations" : "traces"}`,
    `WHERE ${column} >= {dashboard_context_period_start:DateTime64(3)}`,
    `  AND ${column} < {dashboard_context_period_end:DateTime64(3)}`,
  ].join("\n");
}

/** The most spent in one UTC day across cost rows. */
export function maxDailySpend(rows: readonly Readonly<{ amount: number; atMs: number }>[]): number {
  const byDay = new Map<number, number>();
  for (const row of rows) {
    const day = Math.floor(row.atMs / DAY_MS);
    byDay.set(day, (byDay.get(day) ?? 0) + row.amount);
  }
  return Math.max(0, ...byDay.values());
}

/** Twice the most the daily clustering spent in a day, up to the cent, at least the floor. */
export function topicMoveDailyCapUsd(maxDailyUsd: number): number {
  const doubled = Math.ceil(maxDailyUsd * 2 * 100) / 100;
  return Math.max(TOPIC_MOVE_CAP_FLOOR_USD, doubled);
}

/** The top-level topics, which the evaluation keeps; subtopics shape the old tree only. */
export function topLevelTopicsOf(
  rows: readonly TopicClusteringSeedTopicRow[],
): TopicClusteringSeedTopicRow[] {
  return rows.filter((row) => row.parentId === null);
}

export type TopicMoveLabel =
  | Readonly<{ kind: "labelled"; label: string }>
  | Readonly<{ kind: "topic_gone" }>;

/** The name a trace's result carries: its topic's, or its parent's when the id names a subtopic. */
export function topicLabelOf({
  topicId,
  topics,
}: {
  topicId: string;
  topics: ReadonlyMap<string, TopicClusteringSeedTopicRow>;
}): TopicMoveLabel {
  const topic = topics.get(topicId);
  const topLevel = topic?.parentId ? topics.get(topic.parentId) : topic;
  return topLevel ? { kind: "labelled", label: topLevel.name } : { kind: "topic_gone" };
}

/** One trace's backfill result id: the same on every run, so a resend is the same result. */
export function topicBackfillEvaluationId({
  monitorId,
  traceId,
}: {
  monitorId: string;
  traceId: string;
}): string {
  const hash = createHash("sha256").update(`topic-backfill:${monitorId}:${traceId}`).digest("hex");
  return `eval_topicmove_${hash.slice(0, 32)}`;
}

/** The backfill's saved position, `<occurredAtMs>:<traceId>`. */
export function backfillCursorOf(after: readonly [number, string]): string {
  return `${after[0]}:${after[1]}`;
}

export function parseBackfillCursor(cursor: string | null): [number, string] | undefined {
  if (!cursor) return undefined;
  const split = cursor.indexOf(":");
  const occurredAtMs = Number(cursor.slice(0, split));
  if (split < 1 || !Number.isFinite(occurredAtMs)) return undefined;
  return [occurredAtMs, cursor.slice(split + 1)];
}
