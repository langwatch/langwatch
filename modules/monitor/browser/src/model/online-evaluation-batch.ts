/**
 * The batch level as the editor holds it: the period a batch covers, the item it judges, the
 * WHERE that bounds its statement by the window, and the words for its schedule. Pure. ADR-261.
 * @see modules/monitor/specs/online-evaluation-editor-batch-level.feature
 */
import {
  MONITOR_BATCH_PERIODS,
  monitorBatchPeriodOf,
  monitorScheduleSchema,
  type MonitorBatchPeriod,
  type MonitorSchedule,
} from "@langwatch/monitor-contract";

import type { EditorLevel } from "./online-evaluation-query-words.ts";

export type BatchSchedule = MonitorSchedule;

/** The periods the editor offers, in the order it shows them. */
export const BATCH_PERIOD_OPTIONS: readonly { value: MonitorBatchPeriod; label: string }[] = [
  { value: "hourly", label: "Hourly" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
];

const PERIOD_NOUNS: Record<MonitorBatchPeriod, string> = {
  hourly: "hour",
  daily: "day",
  weekly: "week",
};

const PERIOD_SLOTS: Record<MonitorBatchPeriod, string> = {
  hourly: "Every hour",
  daily: "Every day at 00:00",
  weekly: "Every Monday at 00:00",
};

export function isBatchPeriod(value: string | null): value is MonitorBatchPeriod {
  return value !== null && value in MONITOR_BATCH_PERIODS;
}

/** The viewer's time zone, which a new schedule runs in. */
export function viewerTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** A schedule on one of the offered periods, in a time zone. */
export function scheduleOf({
  period,
  timezone,
}: {
  period: MonitorBatchPeriod;
  timezone: string;
}): BatchSchedule {
  return { cron: MONITOR_BATCH_PERIODS[period], timezone };
}

/** A stored schedule as the editor holds it; absent or unreadable, every day in this zone. */
export function batchScheduleOf({
  stored,
  timezone,
}: {
  stored: unknown;
  timezone: string;
}): BatchSchedule {
  const parsed = monitorScheduleSchema.safeParse(stored);
  return parsed.success ? parsed.data : scheduleOf({ period: "daily", timezone });
}

/** "hour", "day", "week"; a schedule the editor does not offer is a "batch". */
export function periodNounOf(schedule: BatchSchedule): string {
  const period = monitorBatchPeriodOf(schedule.cron);
  return period === "custom" ? "batch" : PERIOD_NOUNS[period];
}

/** The window a run covers, after "over". */
function windowWordsOf(schedule: BatchSchedule): string {
  if (schedule.windowDays !== undefined) {
    return schedule.windowDays === 1 ? "the day before" : `the ${schedule.windowDays} days before`;
  }
  const period = monitorBatchPeriodOf(schedule.cron);
  return period === "custom"
    ? "the time since the slot before"
    : `the ${PERIOD_NOUNS[period]} before`;
}

/** One line under the settings: when a batch runs and what it covers, in present tense. */
export function batchHintOf({
  schedule,
  viewerZone,
}: {
  schedule: BatchSchedule;
  viewerZone: string;
}): string {
  const period = monitorBatchPeriodOf(schedule.cron);
  const slot = period === "custom" ? `On the schedule ${schedule.cron}` : PERIOD_SLOTS[period];
  const zone = schedule.timezone === viewerZone ? "" : ` (${schedule.timezone})`;
  return `${slot}${zone}, over ${windowWordsOf(schedule)}.`;
}

/** The column a batch over these items is bounded by: a trace's time, a conversation's last. */
function periodColumnOf(item: EditorLevel): string {
  return item === "conversation" ? "LastTraceAt" : "OccurredAt";
}

/** The two conditions that bound a batch statement by its window. */
export function periodConditionsOf(item: EditorLevel): readonly string[] {
  const column = periodColumnOf(item);
  return [
    `${column} >= {dashboard_context_period_start:DateTime64(3)}`,
    `${column} < {dashboard_context_period_end:DateTime64(3)}`,
  ];
}

const PERIOD_CONDITION =
  /^\(?\s*(?:OccurredAt|LastTraceAt)\s*(?:>=|<)\s*\{\s*dashboard_context_period_(?:start|end)\s*:\s*DateTime64\(3\)\s*\}\s*\)?$/i;

/** Whether a condition is one of the window bounds the batch level writes itself. */
export function isPeriodCondition(text: string): boolean {
  return PERIOD_CONDITION.test(text.trim());
}

/** Comments and literals drop; a quoted identifier keeps its name, with no brackets in it. */
const COMMENTS_STRINGS_AND_IDENTIFIERS =
  /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^'\\]|\\.|'')*'|`((?:[^`]|``)*)`|"((?:[^"]|"")*)"/g;

function unquotedOf(statement: string): string {
  return statement.replace(
    COMMENTS_STRINGS_AND_IDENTIFIERS,
    (_, backticked?: string, doubleQuoted?: string) => {
      const identifier = backticked ?? doubleQuoted;
      return identifier === undefined ? " " : ` ${identifier.replace(/\W/g, "_")} `;
    },
  );
}

const FROM_CONVERSATIONS = /\bfrom\s+conversations(?!\w)/i;

/** The statement's own text: no comments, literals or anything inside parentheses. */
function outerTextOf(statement: string): string {
  let depth = 0;
  let outer = "";
  for (const char of unquotedOf(statement)) {
    if (char === "(") depth += 1;
    if (depth === 0) outer += char;
    if (char === ")") depth = Math.max(0, depth - 1);
  }
  return outer;
}

/** The item a stored batch statement judges: a conversation when its own FROM reads that view. */
export function batchItemOf(statement: string | undefined): EditorLevel {
  return statement !== undefined && FROM_CONVERSATIONS.test(outerTextOf(statement))
    ? "conversation"
    : "trace";
}

/** The most items one batch judges; the rest of a window's matches are left (ADR-261). */
export const BATCH_ITEM_LIMIT = 10_000;

const PERIOD_DAYS: Record<MonitorBatchPeriod, number> = { hourly: 1 / 24, daily: 1, weekly: 7 };

/**
 * What the editor says before saving when the estimate matches more items a window than one
 * batch judges; undefined under the limit, or for a schedule the editor does not offer.
 */
export function batchLimitNoteOf({
  schedule,
  matchedPerDay,
  items,
}: {
  schedule: BatchSchedule;
  matchedPerDay: number;
  items: string;
}): string | undefined {
  const period = monitorBatchPeriodOf(schedule.cron);
  if (period === "custom" && schedule.windowDays === undefined) return undefined;
  const days = schedule.windowDays ?? (period === "custom" ? 1 : PERIOD_DAYS[period]);
  const perWindow = Math.round(matchedPerDay * days);
  if (perWindow <= BATCH_ITEM_LIMIT) return undefined;
  const limit = BATCH_ITEM_LIMIT.toLocaleString("en-US");
  return (
    `About ${perWindow.toLocaleString("en-US")} ${items} match each ${periodNounOf(schedule)}. ` +
    `Each batch judges the first ${limit} and leaves the rest.`
  );
}

/** How often the Batches section reads its windows: sooner while one judges. ADR-261. */
export function batchesRefreshMsOf(
  batches: readonly Readonly<{ status: string }>[] | undefined,
): number {
  return batches?.some((batch) => batch.status === "running") ? 15_000 : 60_000;
}
