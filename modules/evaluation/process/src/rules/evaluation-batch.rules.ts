/**
 * A batch-level online evaluation's pure rules: which windows of its schedule are due, how one
 * window pages its items, and what a batch item's command carries. ADR-261.
 */
import {
  LangWatchQLRateLimitedError,
  LWQL_PERIOD_END_PARAMETER,
  LWQL_PERIOD_START_PARAMETER,
  type LangWatchQLTimeWindow,
} from "@langwatch/analytics-contract";
/**
 * A batch-level online evaluation's pure rules: which windows of its schedule are due, how one
 * window pages its items, and what a batch item's command carries. ADR-261.
 */
import {
  EVALUATION_BUDGET_SKIP_REASON,
  EVALUATION_DAILY_CAP_SKIP_REASON,
  EVALUATION_SPEND_SKIP_REASONS,
} from "@langwatch/evaluation-contract";
import {
  evaluatorRunsQueryEngine,
  evaluatorRunsTopicClustering,
  evaluatorTypeAliasOfVersion,
  QUERY_EVALUATOR_TYPE,
  TOPIC_CLUSTERING_EVALUATOR_TYPE,
} from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
import type { MonitorSchedule, MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { cronFireTimesAtOrBefore, Temporal } from "@langwatch/time";
import { TOPIC_TEXT_MAX_CHARACTERS } from "@langwatch/topic-contract";
import { conversationSaidText } from "@langwatch/trace-contract/conversation";

import {
  topicWindowFailureOf,
  topicWindowFailureReasonOf,
} from "./evaluation-topic-clustering.rules.ts";
import { checkCallsNoModel, spendDayOf } from "./online-evaluation-budget.rules.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** How often the batch clock wakes. */
export const BATCH_TICK_MS = 60_000;
/** The most closed windows run at once after a gap, newest kept. */
export const BATCH_CATCH_UP_WINDOWS = 7;
/** Items one keys pass reads, by what a batch item is. */
export const BATCH_KEYS_PER_PASS = { traces: 1_000, conversations: 200 } as const;
/** The most items one window sends to the judge; past it the window reads limited. */
export const BATCH_MAX_ITEMS = 10_000;
/** The most matching rows the count pass counts. */
export const BATCH_COUNT_LIMIT = 100_000;
/** Batch evaluations the clock reads per page of its cross-project listing. */
export const BATCH_SCHEDULES_PER_PAGE = 500;
/** Pages of batch evaluations one tick reads: 200,000 evaluations across every project. */
export const BATCH_SCHEDULE_PAGES_PER_TICK = 400;
/** A window still running this long after it started stopped with its worker. */
export const BATCH_STALE_RUNNING_MS = 60 * 60 * 1000;
/** How long a sent batch item's job id absorbs a resend. */
export const BATCH_ITEM_DEDUP_TTL_MS = 2 * DAY_MS;

/** Why a batch item judged nothing, as the skipped run records it. */
export const BATCH_SKIP = {
  moved: "The online evaluation no longer runs at batch level",
} as const;

/** One window of a schedule, in epoch milliseconds, half-open: `[startMs, endMs)`. */
/** A window; `owed` when it covers time from the first window start no recorded window covers. */
export type BatchWindow = Readonly<{ startMs: number; endMs: number; owed?: true }>;

/** An evaluation's earliest recorded window, and whether a crash left it failed. */
export type BatchFirstWindow = Readonly<{ startMs: number; endMs: number; crashed: boolean }>;

/** How a window ended; `crashed` is one whose worker stopped, which the clock may run again. */
export type BatchWindowStatus = "running" | "judged" | "capped" | "limited" | "failed" | "crashed";

/** The status a window is shown and reported with: a crash reads as a failure. */
export function shownBatchStatusOf<Status extends BatchWindowStatus>(
  status: Status,
): Exclude<Status, "crashed"> | "failed" {
  return status === "crashed" ? "failed" : (status as Exclude<Status, "crashed">);
}

/** What one batch item's judged run counts as in its window. */
export type BatchItemOutcome = "judged" | "capped" | "skipped" | "failed";

/** The window that ends at `endMs`: back to the slot before it, or `windowDays` when set. */
export function batchWindowEndingAt({
  schedule,
  endMs,
}: {
  schedule: MonitorSchedule;
  endMs: number;
}): BatchWindow {
  if (schedule.windowDays !== undefined) {
    return { startMs: endMs - schedule.windowDays * DAY_MS, endMs };
  }
  const [, previous] = cronFireTimesAtOrBefore({
    cron: schedule.cron,
    timezone: schedule.timezone,
    atOrBeforeMs: endMs,
    count: 2,
  });
  return { startMs: previous ?? endMs - DAY_MS, endMs };
}

/** The latest closed window at `nowMs`; a schedule that never fired before it closes a day. */
export function getLatestClosedBatchWindow({
  schedule,
  nowMs,
}: {
  schedule: MonitorSchedule;
  nowMs: number;
}): BatchWindow {
  const [end] = cronFireTimesAtOrBefore({
    cron: schedule.cron,
    timezone: schedule.timezone,
    atOrBeforeMs: nowMs,
    count: 1,
  });
  return batchWindowEndingAt({ schedule, endMs: end ?? Math.floor(nowMs / DAY_MS) * DAY_MS });
}

/**
 * Windows due at `nowMs`, oldest first: the latest closed one, or every slot since the last run
 * (at most {@link BATCH_CATCH_UP_WINDOWS}). With a first window start, uncovered time from it
 * comes first, owed. None reads before that start or, without `windowDays`, twice (ADR-266).
 */
export function dueBatchWindows({
  schedule,
  nowMs,
  lastEndMs,
  firstStartMs,
  first,
}: {
  schedule: MonitorSchedule;
  nowMs: number;
  lastEndMs: number | null;
  /** Where the first window starts, when the evaluation was created with one. */
  firstStartMs?: number | null;
  /** The earliest recorded window, when there is one. */
  first?: BatchFirstWindow | null;
}): BatchWindow[] {
  const owedWindows = owedWindowsFrom({
    schedule,
    firstStartMs,
    first: first ?? null,
    lastEndMs,
    nowMs,
  });
  if (lastEndMs === null && owedWindows.length > 0) return owedWindows;
  const readUntilMs = schedule.windowDays === undefined ? lastEndMs : null;
  const earliestMs = Math.max(firstStartMs ?? -Infinity, readUntilMs ?? -Infinity);
  const later = slotWindows({ schedule, sinceMs: lastEndMs, untilMs: nowMs })
    .filter((window) => window.endMs > earliestMs)
    .map((window) => ({ ...window, startMs: Math.max(window.startMs, earliestMs) }));
  return [...owedWindows, ...later];
}

/**
 * The time from the first window start no window covers: all of it before any window ran, up to
 * the start of an earliest window an older release recorded later, or a first window a crash
 * failed, by its recorded bounds so a slot moved since still reclaims it under its key (ADR-266).
 */
function owedWindowsFrom({
  schedule,
  firstStartMs,
  first,
  lastEndMs,
  nowMs,
}: {
  schedule: MonitorSchedule;
  firstStartMs?: number | null;
  first: BatchFirstWindow | null;
  lastEndMs: number | null;
  nowMs: number;
}): BatchWindow[] {
  if (firstStartMs == null) return [];
  if (!first) {
    if (lastEndMs !== null) return [];
    return owedWindowsOf({ schedule, sinceMs: firstStartMs, untilMs: nowMs });
  }
  if (first.startMs > firstStartMs) {
    const owed = owedWindowsOf({ schedule, sinceMs: firstStartMs, untilMs: first.startMs });
    const reachedMs = owed.at(-1)?.endMs ?? firstStartMs;
    if (reachedMs >= first.startMs) return owed;
    return [...owed, { startMs: reachedMs, endMs: first.startMs, owed: true as const }];
  }
  if (first.crashed && first.endMs > firstStartMs) {
    return [{ startMs: Math.max(first.startMs, firstStartMs), endMs: first.endMs, owed: true }];
  }
  return [];
}

/**
 * Whether the latest slot at `nowMs` is the schedule's last of its UTC day, the day a cap covers.
 * Refused late traces go out only then, so they never take the cap of the day's other windows.
 */
export function isLastBatchSlotOfDay({
  schedule,
  nowMs,
}: {
  schedule: MonitorSchedule;
  nowMs: number;
}): boolean {
  const slotAt = (atOrBeforeMs: number) =>
    cronFireTimesAtOrBefore({
      cron: schedule.cron,
      timezone: schedule.timezone,
      atOrBeforeMs,
      count: 1,
    })[0];
  const slot = slotAt(nowMs);
  return slot === undefined || slotAt(spendDayOf(slot).endsAt - 1) === slot;
}

/**
 * The windows ending at the slots after `sinceMs` up to `untilMs`, at most the newest
 * {@link BATCH_CATCH_UP_WINDOWS}; with no `sinceMs`, only the latest closed one.
 */
function slotWindows({
  schedule,
  sinceMs,
  untilMs,
}: {
  schedule: MonitorSchedule;
  sinceMs: number | null;
  untilMs: number;
}): BatchWindow[] {
  return cronFireTimesAtOrBefore({
    cron: schedule.cron,
    timezone: schedule.timezone,
    atOrBeforeMs: untilMs,
    count: sinceMs === null ? 1 : BATCH_CATCH_UP_WINDOWS,
  })
    .filter((end) => sinceMs === null || end > sinceMs)
    .toSorted((left, right) => left - right)
    .map((endMs) => batchWindowEndingAt({ schedule, endMs }));
}

/** Owed time as windows: the oldest reaches back to its start, and none starts before it. */
function owedWindowsOf({
  schedule,
  sinceMs,
  untilMs,
}: {
  schedule: MonitorSchedule;
  sinceMs: number;
  untilMs: number;
}): BatchWindow[] {
  return slotWindows({ schedule, sinceMs, untilMs }).map((window, index) => ({
    startMs: index === 0 ? sinceMs : Math.max(window.startMs, sinceMs),
    endMs: window.endMs,
    owed: true as const,
  }));
}

/**
 * The earliest recorded window as the clock reads it. Releases before the `crashed` status stored
 * a crash as failed with {@link BATCH_STALE_REASON}, so those rows read as crashed too.
 */
export function batchFirstWindowOf(
  earliest: Readonly<{
    periodStartMs: number;
    periodEndMs: number;
    status: string;
    error: string | null;
  }>,
): BatchFirstWindow {
  return {
    startMs: earliest.periodStartMs,
    endMs: earliest.periodEndMs,
    crashed:
      earliest.status === "crashed" ||
      (earliest.status === "failed" && earliest.error === BATCH_STALE_REASON),
  };
}

/** A millisecond instant as an ISO string with its milliseconds, as a dashboard window has. */
function isoOf(ms: number): string {
  return Temporal.Instant.fromEpochMilliseconds(ms).toString({ fractionalSecondDigits: 3 });
}

/** The period parameters a window binds, as a dashboard binds its own. */
export function batchTimeWindowOf(window: BatchWindow): LangWatchQLTimeWindow {
  return {
    start: isoOf(window.startMs),
    end: isoOf(window.endMs),
  };
}

const BATCH_PAGE_TRACE_IDS = "batch_page_trace_ids";

/**
 * Each page trace's conversation, so a trace-level item keys as its conversation (ADR-262). The
 * lookup reaches as far back as a statement may (ADR-261: a baseline of the start minus 28 days).
 */
export function batchTraceConversationsQueryOf(traceIds: readonly string[]): {
  sql: string;
  parameters: Record<string, unknown>;
} {
  return {
    sql: `SELECT DISTINCT TraceId, ConversationId FROM trace_metrics
WHERE TraceId IN {${BATCH_PAGE_TRACE_IDS}:Array(String)} AND ConversationId != ''
  AND OccurredAt >= {${LWQL_PERIOD_START_PARAMETER}:DateTime64(3)} - INTERVAL 28 DAY
  AND OccurredAt < {${LWQL_PERIOD_END_PARAMETER}:DateTime64(3)} + INTERVAL 1 DAY`,
    parameters: { [BATCH_PAGE_TRACE_IDS]: traceIds },
  };
}

/** One run per evaluation, due window and tick: a window released for the next tick runs again. */
export function batchRunDedupId(data: {
  monitorId: string;
  dueEndMs: number;
  occurredAt: number;
}): string {
  return `batch:${data.monitorId}:${data.dueEndMs}:${data.occurredAt}`;
}

/**
 * One batch item's job identity: the evaluation, the window and the trace, and for one judged
 * again after a spent cap refused it, the day of the retry.
 */
export function batchItemJobId(
  data: {
    tenantId: string;
    evaluatorId: string;
    traceId: string;
    batch?: { periodEndMs: number } | undefined;
  },
  { retryDay }: { retryDay?: string } = {},
): string {
  const id = `exec:${data.tenantId}:batch:${data.evaluatorId}:${data.batch?.periodEndMs ?? 0}:${data.traceId}`;
  return retryDay === undefined ? id : `${id}:retry:${retryDay}`;
}

/** The status a window ends with, from how its paging stopped and the items it may read. */
export function batchWindowStatusOf({
  capped,
  sent,
  matched,
  limit = BATCH_MAX_ITEMS,
}: {
  capped: boolean;
  sent: number;
  matched: number;
  limit?: number;
}): Exclude<BatchWindowStatus, "running" | "failed" | "crashed"> {
  if (capped) return "capped";
  if (sent >= limit && matched > sent) return "limited";
  return "judged";
}

/**
 * The spent limits after which a late trace is sent again. Not the monthly maximum of PII checks:
 * like a trace that arrived in time, one it refused stays unchecked and is never billed later.
 */
export const BATCH_RESENT_SKIP_REASONS: readonly string[] = [
  EVALUATION_DAILY_CAP_SKIP_REASON,
  EVALUATION_BUDGET_SKIP_REASON,
];

/**
 * What a run counts as for its window, read off its status and reason code: a skip on a spent cap
 * or budget is capped, an error failed. A run not settled yet is pending and counts as nothing.
 */
export function batchItemOutcomeOf({
  status,
  reason,
}: {
  status: string;
  reason: string | null | undefined;
}): BatchItemOutcome | "pending" {
  if (status === "processed") return "judged";
  if (status === "skipped") {
    return EVALUATION_SPEND_SKIP_REASONS.includes(reason ?? "") ? "capped" : "skipped";
  }
  if (status === "error") return "failed";
  return "pending";
}

/** How long in all a window that began reading waits for the project's LangWatchQL limit. */
export const BATCH_ADMISSION_WAIT_MS = 10 * 60 * 1000;
const ADMISSION_RETRY_MS = { min: 1_000, fallback: 10_000, max: 60_000 } as const;

/** What a refused admission does: wait before asking the limit again, or halt the window. */
export type BatchAdmissionStep =
  | Readonly<{ kind: "wait"; ms: number }>
  | Readonly<{ kind: "halt" }>;

/**
 * A window that began reading waits for the per-minute limit; any other refusal, or a wait that
 * would pass {@link BATCH_ADMISSION_WAIT_MS} in all, halts it for the next tick.
 */
export function batchAdmissionStepOf({
  error,
  waitedMs,
}: {
  error: unknown;
  waitedMs: number;
}): BatchAdmissionStep {
  if (!(error instanceof LangWatchQLRateLimitedError)) return { kind: "halt" };
  const seconds = Number(error.meta?.retryAfterSeconds);
  const ms = Number.isFinite(seconds)
    ? Math.min(Math.max(seconds * 1000, ADMISSION_RETRY_MS.min), ADMISSION_RETRY_MS.max)
    : ADMISSION_RETRY_MS.fallback;
  return waitedMs + ms > BATCH_ADMISSION_WAIT_MS ? { kind: "halt" } : { kind: "wait", ms };
}

/** Whether the monitor runs a query engine, which calls no judge and holds no cap (ADR-247). */
export function batchRunsQueryEngine(
  monitor: Pick<MonitorWithEvaluator, "checkType" | "parameters" | "evaluator">,
): boolean {
  if (monitor.checkType === QUERY_EVALUATOR_TYPE) return true;
  return evaluatorRunsQueryEngine(
    monitor.evaluator ?? {
      type: "evaluator",
      config: { evaluatorType: monitor.checkType, settings: monitor.parameters },
    },
  );
}

/** Whether a page of the monitor's items can spend: false for a query engine or a rule check. */
export function batchCallsAModel(
  monitor: Pick<MonitorWithEvaluator, "checkType" | "parameters" | "evaluator">,
): boolean {
  if (batchRunsQueryEngine(monitor)) return false;
  if (!monitor.evaluator) return !checkCallsNoModel(monitor.checkType);
  const alias = evaluatorTypeAliasOfVersion(monitor.evaluator);
  return alias.kind !== "alias" || !checkCallsNoModel(alias.evaluatorType);
}

/**
 * Whether a batch item carries the system-created mark: only while the evaluator it runs, at its
 * resolved version, is still topic clustering, so any edit to another engine bills (ADR-266).
 */
export function batchItemIsSystemCreated(
  monitor: Pick<MonitorWithEvaluator, "systemCreated" | "checkType" | "parameters" | "evaluator">,
): boolean {
  if (monitor.systemCreated !== true) return false;
  return evaluatorRunsTopicClustering(
    monitor.evaluator ?? {
      type: "evaluator",
      config: { evaluatorType: monitor.checkType, settings: monitor.parameters },
    },
  );
}

/** Whether a batch-level evaluation runs topic clustering over its whole window (ADR-262). */
export function batchRunsTopicClustering(
  monitor: Pick<MonitorWithEvaluator, "checkType" | "parameters" | "evaluator">,
): boolean {
  if (monitor.checkType === TOPIC_CLUSTERING_EVALUATOR_TYPE) return true;
  return evaluatorRunsTopicClustering(
    monitor.evaluator ?? {
      type: "evaluator",
      config: { evaluatorType: monitor.checkType, settings: monitor.parameters },
    },
  );
}

function textOfValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  return JSON.stringify(value);
}

/**
 * An item's text to group: its variables in order, a conversation as what was said in it, joined
 * by lines and cut to 2,000 characters.
 */
export function topicTextOf(variables: Readonly<Record<string, unknown>>): string {
  return Object.values(variables)
    .map((value) => conversationSaidText(textOfValue(value)).trim())
    .filter((text) => text.length > 0)
    .join("\n")
    .slice(0, TOPIC_TEXT_MAX_CHARACTERS);
}

/** How a window's items settled: judged, capped, skipped and failed. */
export type BatchItemCounts = Readonly<Record<BatchItemOutcome, number>>;

/** What a window's judged items said: passes among those with a verdict, and their scores. */
export type BatchVerdicts = Readonly<{
  passed: number;
  withVerdict: number;
  scored: number;
  scoreSum: number;
}>;

/** A window's counts over its runs, with what its judged items said. */
export type BatchWindowRunCounts = BatchItemCounts & BatchVerdicts;

/** A batch run as its window's counts read it. */
export type BatchItemRun = Readonly<{
  /** What counts once: its trace, or its conversation in an evaluation over conversations. */
  item: string;
  status: string;
  reason: string | null;
  updatedAt: number;
  passed?: boolean | null | undefined;
  score?: number | null | undefined;
}>;

/**
 * A window's counts over its runs: each item once, as its latest run's outcome, so a replay or
 * a resend under a new evaluation id never counts twice.
 */
export function batchCountsOfRuns(runs: readonly BatchItemRun[]): BatchWindowRunCounts {
  const latest = new Map<string, BatchItemRun>();
  for (const run of runs) {
    const known = latest.get(run.item);
    if (!known || run.updatedAt >= known.updatedAt) latest.set(run.item, run);
  }
  const counts = { judged: 0, capped: 0, skipped: 0, failed: 0 };
  const verdicts = { passed: 0, withVerdict: 0, scored: 0, scoreSum: 0 };
  for (const run of latest.values()) {
    const outcome = batchItemOutcomeOf({ status: run.status, reason: run.reason });
    if (outcome !== "pending") counts[outcome] += 1;
    if (outcome === "judged") addVerdict({ verdicts, run });
  }
  return { ...counts, ...verdicts };
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** Adds one judged run's pass or fail and score to the window's verdicts. */
function addVerdict({
  verdicts,
  run,
}: {
  verdicts: Mutable<BatchVerdicts>;
  run: BatchItemRun;
}): void {
  if (run.passed != null) {
    verdicts.withVerdict += 1;
    if (run.passed) verdicts.passed += 1;
  }
  if (run.score != null) {
    verdicts.scored += 1;
    verdicts.scoreSum += run.score;
  }
}

/** The reason a member reads on a window that ran past {@link BATCH_STALE_RUNNING_MS}. */
export const BATCH_STALE_REASON = "Took longer than an hour";

/** The reason a member reads on a window whose statement failed for a cause we cannot name. */
export const BATCH_UNEXPLAINED_REASON =
  "The statement could not be read over this window. Test it shows the error; the next window runs on schedule.";

/**
 * A failed window's reason: a topic grouping names the model that failed, a refusal names its
 * fix, anything else points to Test it.
 */
export function batchFailureReasonOf(error: unknown): string {
  const topic = topicWindowFailureOf(error);
  if (topic.kind === "topic") return topicWindowFailureReasonOf(topic.failure);
  return error instanceof HandledError && error.fault === "customer"
    ? error.message
    : BATCH_UNEXPLAINED_REASON;
}

/** The ends a counts read lists, and which of those windows count conversations. */
export function batchCountEndsOf(
  windows: readonly Readonly<{ periodEndMs: number; byConversation: boolean | null }>[],
): { periodEndsMs: number[]; conversationEndsMs: number[] } {
  const byConversation = windows.filter((window) => window.byConversation === true);
  return {
    periodEndsMs: windows.map((window) => window.periodEndMs),
    conversationEndsMs: byConversation.map((window) => window.periodEndMs),
  };
}
