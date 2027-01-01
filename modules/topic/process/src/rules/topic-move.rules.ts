/**
 * The move from the daily topic clustering to a topic clustering online evaluation: the
 * statement, the cap, which topics carry over, and the backfill's keys and labels. ADR-266.
 * @see modules/topic/specs/topic-move-to-evaluation.feature
 */
import { createHash } from "node:crypto";

import type { Trigger } from "@langwatch/automation-contract";
import {
  SYSTEM_EVALUATOR_SLUGS,
  TOPIC_CLUSTERING_EVALUATOR_TYPE,
} from "@langwatch/evaluator-contract";
import { derive } from "@langwatch/ksuid";
import { type Monitor, monitorRunsAfterOf } from "@langwatch/monitor-contract";
import { TOPIC_CONVERSATION_STATEMENT, TOPIC_TRACE_STATEMENT } from "@langwatch/topic-contract";

import type { TopicClusteringSeedTopicRow } from "../repositories/topic-clustering.repository.ts";
import { nextDailySlot } from "./topic-clustering-process.rules.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** How far back the move writes history, and reads the daily clustering's spend. */
export const TOPIC_MOVE_BACKFILL_DAYS = 30;
export const TOPIC_MOVE_SPEND_DAYS = 90;
export const TOPIC_MOVE_BACKFILL_PAGE = 500;
/** Pages one pass sends before it yields; the next pass resumes from the saved position. */
export const TOPIC_MOVE_BACKFILL_PAGES_PER_PASS = 200;
/** Results sent a minute across every project and worker, so history never crowds live work. */
export const TOPIC_MOVE_RESULTS_PER_MINUTE = 1_500;
/** How long one pass sends history, all projects together, so the steps after it get their turn. */
export const TOPIC_MOVE_HISTORY_MS_PER_PASS = 5 * 60_000;
/** One pass an hour sends history on the whole installation, however often a pass starts. */
export const TOPIC_MOVE_HISTORY_ROUND_SECONDS = 60 * 60;

/** A daily cap never below this, so a project that spent little still clusters. */
export const TOPIC_MOVE_CAP_FLOOR_USD = 1;

/** The evaluation's name, which a member may change later. */
export const TOPIC_MOVE_EVALUATION_NAME = "Topics";

/** The slug of the evaluator the move creates, which finds it again on a re-run. */
export const TOPIC_MOVE_EVALUATOR_SLUG = SYSTEM_EVALUATOR_SLUGS.topicMove;

/** The second every derived id carries (2026-12-19 UTC), so each pass derives the same id. */
const TOPIC_MOVE_ID_SECONDS = 1_797_638_400;

/** How many derived evaluator ids the move tries before it finishes as `evaluator_id_taken`. */
export const TOPIC_MOVE_EVALUATOR_ID_ATTEMPTS = 5;

/**
 * The id of the evaluator or online evaluation the move creates for a project: a KSUID of that
 * resource, derived from the project, so every pass, a stale one included, targets one object.
 * `index` walks to the next evaluator id when an older evaluator holds one (ADR-266, decision 5).
 */
export function topicMoveObjectId({
  resource,
  projectId,
  environment,
  index = 0,
}: {
  resource: "evaluator" | "monitor";
  projectId: string;
  environment: string;
  index?: number;
}): string {
  const name = `topic-move:${resource}:${projectId}${index === 0 ? "" : `:${index}`}`;
  const seed = createHash("sha256").update(name).digest();
  return derive({ environment, resource, timestamp: TOPIC_MOVE_ID_SECONDS, seed }).toString();
}

/** The hold when another pass saved or finished the move first; the next pass carries on. */
export const TOPIC_MOVE_TAKEN_OVER = {
  status: "migrated",
  heldReason: "pending",
  report: { reason: "move_taken_over" },
} as const;

/**
 * What the row's `backfillAfter` holds while its unused evaluation is being removed, and after; a
 * removed row gets a new evaluation once the project's traces get topics (ADR-266, decision 12).
 */
export const TOPIC_MOVE_REMOVING = "removing";
export const TOPIC_MOVE_REMOVED = "removed";

/** How far apart the two times of a monitor's first write can be. */
const FIRST_WRITE_MS = 1_000;

type WrittenMonitor = Pick<
  Monitor,
  "systemCreated" | "enabled" | "createdById" | "updatedById" | "createdAt" | "updatedAt"
>;

/**
 * Whether no write reached the monitor since the system created it enabled. A toggle and a key's
 * edit name no member, so the write time answers for them; a cap stop keeps that time.
 */
export function isUntouchedSystemMonitor(monitor: WrittenMonitor): boolean {
  return (
    monitor.systemCreated === true &&
    monitor.enabled &&
    !monitor.createdById &&
    !monitor.updatedById &&
    monitor.updatedAt.getTime() - monitor.createdAt.getTime() <= FIRST_WRITE_MS
  );
}

type AutomationConditions = Pick<Trigger, "monitorId" | "filters" | "filterQuery" | "query">;

/** The evaluation's name as a whole word, in any case, as a query may compare it lowered. */
const EVALUATION_NAME = new RegExp(String.raw`\b${TOPIC_MOVE_EVALUATION_NAME}\b`, "i");

/**
 * Whether an automation follows the move's online evaluation, or its filters or query name it: by
 * its id, its evaluator's id or its name.
 */
export function doesAutomationNameEvaluation({
  automation: { monitorId: followed, filters, filterQuery, query },
  monitorId,
  evaluatorId,
}: {
  automation: AutomationConditions;
  monitorId: string;
  evaluatorId: string;
}): boolean {
  if (followed === monitorId) return true;
  const conditions = [JSON.stringify(filters ?? null), filterQuery ?? "", query ?? ""].join("\n");
  return (
    conditions.includes(monitorId) ||
    conditions.includes(evaluatorId) ||
    EVALUATION_NAME.test(conditions)
  );
}

/** Whether a monitor, paused or not, reads the results of `monitorId` in its query. */
export function doesMonitorRunAfter({
  monitor,
  monitorId,
}: {
  monitor: Pick<Monitor, "query" | "matchPlan">;
  monitorId: string;
}): boolean {
  return (
    monitorRunsAfterOf(monitor.matchPlan).includes(monitorId) ||
    (monitor.query?.includes(monitorId) ?? false)
  );
}

export type TopicMoveLevel = "trace" | "conversation";

type MonitorShape = Readonly<{ level: string; checkType: string; evaluatorId: string | null }>;

/** Whether an evaluation is the move's: batch-level topic clustering on the move's evaluator. */
export function isTopicMoveMonitor({
  monitor,
  evaluatorId,
}: {
  monitor: MonitorShape;
  evaluatorId: string;
}): boolean {
  return (
    monitor.level === "batch" &&
    monitor.checkType === TOPIC_CLUSTERING_EVALUATOR_TYPE &&
    monitor.evaluatorId === evaluatorId
  );
}

/** One item per trace with its input as the text, or one per conversation with its transcript. */
export function topicMoveStatement(level: TopicMoveLevel): string {
  return level === "conversation" ? TOPIC_CONVERSATION_STATEMENT : TOPIC_TRACE_STATEMENT;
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

/**
 * Twice the most the daily clustering spent in a day, up to the cent, at least the floor. Only
 * float noise below an exact cent is taken off (0.55 * 200 = 110.00000000000001 stays 1.10); a
 * real fraction of a cent, however small, still adds one.
 */
export function topicMoveDailyCapUsd(maxDailyUsd: number): number {
  const scaled = maxDailyUsd * 200;
  const noise = Math.abs(scaled) * Number.EPSILON * 4;
  return Math.max(TOPIC_MOVE_CAP_FLOOR_USD, Math.ceil(scaled - noise) / 100);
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

/** The time range the backfill reads, fixed when it starts so a resumed pass reads the same. */
export type TopicMoveBackfillWindow = Readonly<{ sinceMs: number; beforeMs: number }>;

/**
 * Where the online evaluation's first window starts, saved on it at creation: one day before the
 * last daily slot at or before then. The batch clock catches up from it however late it first
 * runs, and the backfill ends there, so history and live windows meet without gap or overlap.
 */
export function topicMoveFirstWindowStartMs({
  projectId,
  createdAtMs,
}: {
  projectId: string;
  createdAtMs: number;
}): number {
  return nextDailySlot({ projectId, afterMs: createdAtMs - DAY_MS }) - DAY_MS;
}

/** The 30 days the backfill reads, ending where the first live window starts. */
export function topicMoveBackfillWindow({
  beforeMs,
}: {
  beforeMs: number;
}): TopicMoveBackfillWindow {
  return { sinceMs: beforeMs - TOPIC_MOVE_BACKFILL_DAYS * DAY_MS, beforeMs };
}

/** Where the backfill stopped: its window, and the last trace it sent. */
export type TopicMoveBackfillCheckpoint = Readonly<{
  window?: TopicMoveBackfillWindow;
  after?: [number, string];
}>;

/**
 * The backfill's saved position, `<sinceMs>..<beforeMs>|<occurredAtMs>:<traceId>`; before the
 * first result it ends at `|`.
 */
export function backfillCheckpointOf({
  window,
  after,
}: {
  window: TopicMoveBackfillWindow;
  after?: readonly [number, string];
}): string {
  return `${window.sinceMs}..${window.beforeMs}|${after ? `${after[0]}:${after[1]}` : ""}`;
}

/** Reads a saved position; anything without a window reads as no position. */
export function parseBackfillCheckpoint(saved: string | null): TopicMoveBackfillCheckpoint {
  const bar = saved ? saved.indexOf("|") : -1;
  if (!saved || bar < 0) return {};
  const after = parseAfter(saved.slice(bar + 1));
  const [since, before] = saved.slice(0, bar).split("..").map(Number);
  const window =
    since !== undefined && before !== undefined && Number.isFinite(since) && Number.isFinite(before)
      ? { sinceMs: since, beforeMs: before }
      : undefined;
  return { ...(window ? { window } : {}), ...(after ? { after } : {}) };
}

function parseAfter(cursor: string): [number, string] | undefined {
  const split = cursor.indexOf(":");
  const occurredAtMs = Number(cursor.slice(0, split));
  if (split < 1 || !Number.isFinite(occurredAtMs)) return undefined;
  return [occurredAtMs, cursor.slice(split + 1)];
}
