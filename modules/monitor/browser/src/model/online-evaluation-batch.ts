/**
 * The batch level as the editor holds it: the period a batch covers, the item it judges, the
 * WHERE that bounds its statement by the window, and the words for its schedule. Pure. ADR-261.
 * @see modules/monitor/specs/online-evaluation-editor-batch-level.feature
 */
import {
  MONITOR_BATCH_PERIODS,
  dailySlotMinuteOf,
  monitorScheduleSchema,
  type MonitorBatchPeriod,
  type MonitorSchedule,
} from "@langwatch/monitor-contract";
import { nowInstant, type Instant } from "@langwatch/time";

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

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

/** The weekdays a weekly batch can run on, Monday first, as cron numbers (0 is Sunday). */
export const WEEKDAY_OPTIONS: readonly { value: number; label: string }[] = [
  1, 2, 3, 4, 5, 6, 0,
].map((value) => ({ value, label: WEEKDAYS[value] ?? "" }));

function timeLabelOf({ hour, minute }: { hour: number; minute: number }): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** The times a daily or weekly batch can run at: each hour at its minute, "00:37" to "23:37". */
export function hourOptionsOf(minute: number): readonly { value: number; label: string }[] {
  return Array.from({ length: 24 }, (_, hour) => ({
    value: hour,
    label: timeLabelOf({ hour, minute }),
  }));
}

/** The window lengths a daily or weekly batch offers, in days. */
export const WINDOW_DAY_OPTIONS: readonly number[] = [1, 2, 3, 7, 14, 30];

/** When a batch runs, as the editor offers it: the period, and the time and weekday it starts. */
export type BatchSlot = Readonly<{
  period: MonitorBatchPeriod;
  minute: number;
  hour: number;
  weekday: number;
}>;

const MINUTE_FIELD = /^[1-5]?[0-9]$/;
const HOUR_FIELD = /^(?:[0-9]|1[0-9]|2[0-3])$/;
const WEEKDAY_FIELD = /^[0-7]$/;

/**
 * The slot a cron is when the editor can show it: at one minute of every hour, every day at a
 * time or every week on a day at a time; undefined for any other cron.
 */
export function batchSlotOf(cron: string): BatchSlot | undefined {
  const [minuteField = "", hour = "", dayOfMonth, month, weekday = "", ...rest] = cron
    .trim()
    .split(/\s+/);
  if (rest.length > 0 || dayOfMonth !== "*" || month !== "*") return undefined;
  if (!MINUTE_FIELD.test(minuteField)) return undefined;
  const minute = Number(minuteField);
  if (hour === "*" && weekday === "*") return { period: "hourly", minute, hour: 0, weekday: 1 };
  if (!HOUR_FIELD.test(hour)) return undefined;
  if (weekday === "*") return { period: "daily", minute, hour: Number(hour), weekday: 1 };
  if (!WEEKDAY_FIELD.test(weekday)) return undefined;
  return { period: "weekly", minute, hour: Number(hour), weekday: Number(weekday) % 7 };
}

/** The cron a slot runs on. */
export function cronOfSlot(slot: BatchSlot): string {
  if (slot.period === "hourly") return `${slot.minute} * * * *`;
  if (slot.period === "daily") return `${slot.minute} ${slot.hour} * * *`;
  return `${slot.minute} ${slot.hour} * * ${slot.weekday}`;
}

/** The period a cron runs on, or "custom" when the editor cannot show it. */
export function batchPeriodOf(cron: string): MonitorBatchPeriod | "custom" {
  return batchSlotOf(cron)?.period ?? "custom";
}

/** The minute of the hour a project's new batches start at: the one its topic move picks too. */
export function newBatchMinuteOf(projectId: string): number {
  return dailySlotMinuteOf(projectId) % 60;
}

/**
 * A new batch starts at the hour and weekday it is now in its time zone, at the given minute, so
 * batches spread over the day instead of starting together.
 */
export function slotNowOf({
  period,
  minute,
  timezone,
  now = nowInstant(),
}: {
  period: MonitorBatchPeriod;
  minute: number;
  timezone: string;
  now?: Instant;
}): BatchSlot {
  const local = now.toZonedDateTimeISO(timezone);
  return { period, minute, hour: local.hour, weekday: local.dayOfWeek % 7 };
}

export function isBatchPeriod(value: string | null): value is MonitorBatchPeriod {
  return value !== null && value in MONITOR_BATCH_PERIODS;
}

/** The viewer's time zone, which a new schedule runs in. */
export function viewerTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** A schedule on one of the offered periods, in a time zone, at the hour and weekday of `now`. */
export function scheduleOf({
  period,
  minute,
  timezone,
  now,
}: {
  period: MonitorBatchPeriod;
  minute: number;
  timezone: string;
  now?: Instant;
}): BatchSchedule {
  return { cron: cronOfSlot(slotNowOf({ period, minute, timezone, now })), timezone };
}

/** The days a schedule reads back from each run: its window days, else one period. */
export function windowDaysOf(schedule: BatchSchedule): number {
  if (schedule.windowDays !== undefined) return schedule.windowDays;
  return batchPeriodOf(schedule.cron) === "weekly" ? 7 : 1;
}

/** The schedule reading this many days back from each run; one period long leaves the field out. */
export function withWindowDays({
  schedule,
  windowDays,
}: {
  schedule: BatchSchedule;
  windowDays: number;
}): BatchSchedule {
  const period = batchPeriodOf(schedule.cron);
  const isOnePeriod =
    period === "hourly" ||
    (period === "daily" && windowDays === 1) ||
    (period === "weekly" && windowDays === 7);
  const base = { cron: schedule.cron, timezone: schedule.timezone };
  return isOnePeriod ? base : { ...base, windowDays };
}

/**
 * The schedule with part of its slot changed. Moving to another period starts it at the hour and
 * weekday of `now` and keeps its minute; the window goes back to one period. A cron the editor
 * cannot show has no minute to keep, so it takes `newMinute`.
 */
export function withSlot({
  schedule,
  slot,
  newMinute,
  now,
}: {
  schedule: BatchSchedule;
  slot: Partial<BatchSlot>;
  newMinute: number;
  now?: Instant;
}): BatchSchedule {
  const current = batchSlotOf(schedule.cron);
  const isNewPeriod = slot.period !== undefined && slot.period !== current?.period;
  const from =
    isNewPeriod || !current
      ? slotNowOf({
          period: slot.period ?? "daily",
          minute: current?.minute ?? newMinute,
          timezone: schedule.timezone,
          now,
        })
      : current;
  const cron = cronOfSlot({ ...from, ...slot });
  const moved = { cron, timezone: schedule.timezone };
  return isNewPeriod
    ? moved
    : withWindowDays({ schedule: moved, windowDays: windowDaysOf(schedule) });
}

/** A stored schedule as the editor holds it; absent or unreadable, every day at this hour. */
export function batchScheduleOf({
  stored,
  newMinute,
  timezone,
  now,
}: {
  stored: unknown;
  newMinute: number;
  timezone: string;
  now?: Instant;
}): BatchSchedule {
  const parsed = monitorScheduleSchema.safeParse(stored);
  return parsed.success
    ? parsed.data
    : scheduleOf({ period: "daily", minute: newMinute, timezone, now });
}

/** "hour", "day", "week"; a schedule the editor does not offer is a "batch". */
export function periodNounOf(schedule: BatchSchedule): string {
  const period = batchPeriodOf(schedule.cron);
  return period === "custom" ? "batch" : PERIOD_NOUNS[period];
}

/** The window a run covers, after "over". */
function windowWordsOf(schedule: BatchSchedule): string {
  if (schedule.windowDays !== undefined) {
    return schedule.windowDays === 1 ? "the day before" : `the ${schedule.windowDays} days before`;
  }
  const period = batchPeriodOf(schedule.cron);
  return period === "custom"
    ? "the time since the slot before"
    : `the ${PERIOD_NOUNS[period]} before`;
}

/** When the slot runs: "Every hour", "Every day at 14:37", "Every Tuesday at 16:00". */
function slotWordsOf(slot: BatchSlot): string {
  if (slot.period === "hourly") {
    if (slot.minute === 0) return "Every hour";
    return `Every hour at ${slot.minute} ${slot.minute === 1 ? "minute" : "minutes"} past`;
  }
  const at = timeLabelOf(slot);
  return slot.period === "daily"
    ? `Every day at ${at}`
    : `Every ${WEEKDAYS[slot.weekday]} at ${at}`;
}

/** One line under the settings: when a batch runs and what it covers, in present tense. */
export function batchHintOf({
  schedule,
  viewerZone,
}: {
  schedule: BatchSchedule;
  viewerZone: string;
}): string {
  const slot = batchSlotOf(schedule.cron);
  const words = slot ? slotWordsOf(slot) : `On the schedule ${schedule.cron}`;
  const zone = schedule.timezone === viewerZone ? "" : ` (${schedule.timezone})`;
  return `${words}${zone}, over ${windowWordsOf(schedule)}.`;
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

/** Comments and quoted parts, whichever starts first, so a quote in a comment opens nothing. */
const COMMENTS_AND_QUOTED =
  /--[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^'\\]|\\.|'')*'|`(?:[^`]|``)*`|"(?:[^"]|"")*"/g;

const LINE_COMMENT = /^(?:--|#)/;

/**
 * Comments blanked to spaces and quoted parts to quotes, character for character, so offsets stay
 * the same and what is left of a quoted part still reads as a value.
 */
function blankedOf(statement: string): string {
  return statement.replace(COMMENTS_AND_QUOTED, (match) =>
    match.replace(/[^\n]/g, /^['"`]/.test(match) ? "'" : " "),
  );
}

/** Whether a `--` or `#` comment starts in the text, which a parenthesis after it would join. */
function hasLineComment(text: string): boolean {
  return (text.match(COMMENTS_AND_QUOTED) ?? []).some((match) => LINE_COMMENT.test(match));
}

/** The statement without its closing `;`, a comment after it kept in place. */
function withoutClosingSemicolon({ statement, blanked }: { statement: string; blanked: string }) {
  const at = blanked.search(/;[\s;]*$/);
  if (at === -1) return statement;
  const after = statement
    .slice(at)
    .replace(/;/g, (char, i: number) => (blanked[at + i] === ";" ? " " : char));
  return `${statement.slice(0, at)}${after}`.trimEnd();
}

/** Where each keyword of `pattern` starts outside parentheses, in the blanked statement. */
function outerMatchesOf({ blanked, pattern }: { blanked: string; pattern: RegExp }): number[] {
  const depthAt: number[] = [];
  let depth = 0;
  for (const char of blanked) {
    if (char === ")") depth = Math.max(0, depth - 1);
    depthAt.push(depth);
    if (char === "(") depth += 1;
  }
  return [...blanked.matchAll(pattern)].flatMap((match) =>
    depthAt[match.index] === 0 ? [match.index] : [],
  );
}

const CLAUSE_AFTER_WHERE = /\b(?:GROUP\s+BY|HAVING|ORDER\s+BY|LIMIT|SETTINGS|UNION|FORMAT)\b/gi;

/** The clauses whose one word may name a column too. */
const COLUMN_LIKE_CLAUSE = /^(?:LIMIT|SETTINGS|FORMAT)\b/i;
/** What asks for a value next, so the word after it is a column. */
const WANTS_VALUE =
  /(?:[=!<>+*/%,(.|?:[-]|\b(?:WHERE|AND|OR|NOT|IN|I?LIKE|BETWEEN|CASE|WHEN|THEN|ELSE|DIV|MOD))\s*$/i;
/** What follows a value and starts no clause, so the word before it is a column. */
const AFTER_VALUE =
  /^\s*(?:$|[=!<>+*/%,).|?:[-]|(?:AND|OR|NOT|IS|IN|I?LIKE|GLOBAL|BETWEEN|THEN|ELSE|END|DIV|MOD|GROUP|HAVING|ORDER|UNION|LIMIT|SETTINGS|FORMAT)\b)/i;

/** Whether the word at `at` starts a clause, rather than naming a column such as `format`. */
function startsClause({ blanked, at }: { blanked: string; at: number }): boolean {
  const word = COLUMN_LIKE_CLAUSE.exec(blanked.slice(at))?.[0];
  if (word === undefined) return true;
  return (
    !WANTS_VALUE.test(blanked.slice(0, at)) && !AFTER_VALUE.test(blanked.slice(at + word.length))
  );
}

/** A run of the sent statement: copied from the member's text at `from`, or added (`null`). */
type Piece = Readonly<{ text: string; from: number | null }>;

/** A place in a statement, as describe reports it. */
export type StatementAt = Readonly<{ line: number; column: number }>;

/** What a batch sends for a statement, and where a place in it sits in the member's text. */
export type BatchBounding = Readonly<{
  statement: string;
  /** The place in the member's text, undefined when it falls in text the editor added. */
  shownAt: (at: StatementAt) => StatementAt | undefined;
}>;

/** The character offset of a 1-based line and column. */
function offsetOf({ text, at }: { text: string; at: StatementAt }): number {
  const lines = text.split("\n").slice(0, Math.max(0, at.line - 1));
  return lines.reduce((sum, line) => sum + line.length + 1, 0) + at.column - 1;
}

/** The 1-based line and column of a character offset. */
function atOf({ text, offset }: { text: string; offset: number }): StatementAt {
  const before = text.slice(0, offset).split("\n");
  return { line: before.length, column: (before.at(-1)?.length ?? 0) + 1 };
}

function boundingOf({ statement, pieces }: { statement: string; pieces: readonly Piece[] }) {
  const sent = pieces.map((piece) => piece.text).join("");
  const shownAt = (at: StatementAt): StatementAt | undefined => {
    const offset = offsetOf({ text: sent, at });
    const isEnd = offset === sent.length;
    let start = 0;
    for (const piece of pieces) {
      const stop = start + piece.text.length;
      const isInside = offset >= start && (offset < stop || (isEnd && offset === stop));
      if (isInside && piece.from !== null) {
        return atOf({ text: statement, offset: piece.from + offset - start });
      }
      start = stop;
    }
    return undefined;
  };
  return { statement: sent, shownAt };
}

/**
 * The statement a batch runs: as written when it reads both period parameters, else with the
 * window's bounds ANDed into its WHERE, so a batch never reads outside its window. ADR-261.
 */
export function batchBoundingOf({
  statement,
  item,
}: {
  statement: string;
  item: EditorLevel;
}): BatchBounding {
  const blanked = blankedOf(statement);
  const hasBounds = ["start", "end"].every((edge) =>
    blanked.includes(`dashboard_context_period_${edge}`),
  );
  if (hasBounds || statement.trim().length === 0) return { statement, shownAt: (at) => at };
  const body = withoutClosingSemicolon({ statement, blanked });
  const bounds = periodConditionsOf(viewItemOf(body) ?? item);
  const where = outerMatchesOf({ blanked, pattern: /\bWHERE\b/gi })[0];
  // A selected column may be named like a clause, so without a WHERE the search starts at FROM.
  const searchFrom = where ?? outerMatchesOf({ blanked, pattern: /\bFROM\b/gi })[0] ?? 0;
  const tail = outerMatchesOf({ blanked, pattern: CLAUSE_AFTER_WHERE }).find(
    (at) => at > searchFrom && startsClause({ blanked, at }),
  );
  const end = tail ?? body.length;
  const head: Piece = { text: body.slice(0, where ?? end).trimEnd(), from: 0 };
  const rest: Piece[] =
    tail === undefined
      ? []
      : [
          { text: "\n", from: null },
          { text: body.slice(tail), from: tail },
        ];
  if (where === undefined) {
    const added = { text: `\nWHERE ${bounds.join("\n  AND ")}`, from: null };
    return boundingOf({ statement, pieces: [head, added, ...rest] });
  }
  const ownRaw = body.slice(where + "WHERE".length, end);
  const own = ownRaw.trim();
  const ownFrom = where + "WHERE".length + (ownRaw.length - ownRaw.trimStart().length);
  const close = hasLineComment(own) ? "\n)" : ")";
  return boundingOf({
    statement,
    pieces: [
      head,
      { text: `\nWHERE ${bounds.map((bound) => `${bound}\n  AND `).join("")}(`, from: null },
      { text: own, from: ownFrom },
      { text: close, from: null },
      ...rest,
    ],
  });
}

/** The statement a batch sends for the member's text: see batchBoundingOf. */
export function boundedForBatch({ statement, item }: { statement: string; item: EditorLevel }) {
  return batchBoundingOf({ statement, item }).statement;
}

/** Comments and literals drop; a quoted identifier keeps its name, with no brackets in it. */
const COMMENTS_STRINGS_AND_IDENTIFIERS =
  /--[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^'\\]|\\.|'')*'|`((?:[^`]|``)*)`|"((?:[^"]|"")*)"/g;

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

const FROM_TRACES = /\bfrom\s+traces(?!\w)/i;

/** The item the statement's own FROM reads, undefined when it reads neither view. */
function viewItemOf(statement: string): EditorLevel | undefined {
  const outer = outerTextOf(statement);
  if (FROM_CONVERSATIONS.test(outer)) return "conversation";
  return FROM_TRACES.test(outer) ? "trace" : undefined;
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
  const period = batchPeriodOf(schedule.cron);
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

/**
 * What the editor says when each window reaches back further than the time between batches: an
 * item falls in several windows and is judged in each, so the daily estimate undercounts spend.
 */
export function batchOverlapNoteOf({
  schedule,
  item,
}: {
  schedule: BatchSchedule;
  /** One judged item, singular: "trace" or "conversation". */
  item: string;
}): string | undefined {
  const period = batchPeriodOf(schedule.cron);
  if (period === "custom" || schedule.windowDays === undefined) return undefined;
  const times = Math.ceil(schedule.windowDays / PERIOD_DAYS[period]);
  if (times <= 1) return undefined;
  return (
    `Each batch reads ${windowWordsOf(schedule)} and a new one runs every ${PERIOD_NOUNS[period]}, ` +
    `so a ${item} can be judged up to ${times} times and cost up to ${times} times the estimate.`
  );
}

/** How often the Batches section reads its windows: sooner while one judges. ADR-261. */
export function batchesRefreshMsOf(
  batches: readonly Readonly<{ status: string }>[] | undefined,
): number {
  return batches?.some((batch) => batch.status === "running") ? 15_000 : 60_000;
}
