/**
 * The pure half of a draft online evaluation's cost estimate: the window it counts, the
 * statements it counts and sizes, its cache keys, and the arithmetic from a count to a day.
 * @see dev/docs/adr/243-online-evaluation-cost-estimate.md
 */
import { createHash } from "node:crypto";

import type { LangWatchQLProtections } from "@langwatch/analytics-contract";
import type { OnlineEvaluationReader } from "@langwatch/evaluation-contract";
import { readsConversationsView } from "@langwatch/monitor-contract";
import type { Instant } from "@langwatch/time";
import {
  parseMediaRefs,
  RESERVED_INPUT_MEDIA_REFS,
  RESERVED_OUTPUT_MEDIA_REFS,
  TRACE_CONVERSATION_ID_CLICKHOUSE_EXPRESSION,
} from "@langwatch/trace-contract";

import { hasPromptValue } from "../../../rules/judge-prompt-conditions.rules.ts";

/** Above this many traces a day the estimate counts the last 24 hours instead of 7 days. */
export const ESTIMATE_DAILY_TRACE_LIMIT = 100_000;
/** The most matches one count reads in its window; past it the figure is a lower bound. */
export const ESTIMATE_MATCH_COUNT_LIMIT = 1_000_000;
/** Matches read to measure what one call sends. */
export const ESTIMATE_SAMPLE_ROWS = 20;
/** How long a count is reused for the same WHERE, level and viewer. */
export const ESTIMATE_COUNT_TTL_SECONDS = 300;
/** How long a measured call size is reused for the same variables, level and viewer. */
export const ESTIMATE_SIZE_TTL_SECONDS = 900;
/** What one call's variables are taken to weigh when no match could be read: about 1.2k tokens. */
export const ESTIMATE_DEFAULT_TEXT_BYTES = 4_800;
/** The bytes a sampled row counts at most, so one huge trace does not price every call. */
const ESTIMATE_ROW_BYTES_CAP = 1_000_000;

const FROM_PARAMETER = "online_estimate_from";
const TO_PARAMETER = "online_estimate_to";
const HOUR_MS = 60 * 60 * 1000;

/** The window one estimate counts: `[start, end)`. */
export type EstimateWindow = Readonly<{ days: 1 | 7; start: Instant; end: Instant }>;

/** 7 days, or the last 24 hours when the project sent more than the limit in the last day. */
export function estimateWindow({
  tracesLastDay,
  now,
}: {
  tracesLastDay: number;
  now: Instant;
}): EstimateWindow {
  const days = tracesLastDay > ESTIMATE_DAILY_TRACE_LIMIT ? 1 : 7;
  return { days, start: now.subtract({ hours: 24 * days }), end: now };
}

/** The last day, over which the project's traffic decides the window. */
export function lastDayWindow(now: Instant): Readonly<{ start: Instant; end: Instant }> {
  return { start: now.subtract({ milliseconds: 24 * HOUR_MS }), end: now };
}

/** A moment as ClickHouse reads a `DateTime64(3)` parameter: `2026-12-13 10:00:00.000`. */
function dateTime64Of(instant: Instant): string {
  return instant.toString({ fractionalSecondDigits: 3 }).replace("T", " ").replace("Z", "");
}

/** The values the window bound of every estimate statement takes. */
export function windowParameters(window: {
  start: Instant;
  end: Instant;
}): Readonly<Record<string, string>> {
  return { [FROM_PARAMETER]: dateTime64Of(window.start), [TO_PARAMETER]: dateTime64Of(window.end) };
}

const WINDOW_BOUND =
  `OccurredAt >= {${FROM_PARAMETER}:DateTime64(3)} ` +
  `AND OccurredAt < {${TO_PARAMETER}:DateTime64(3)}`;

/**
 * A condition with its whitespace collapsed and its `--` comments dropped outside quotes, so the
 * same WHERE typed with other line breaks or spacing shares a cache entry and no comment can
 * swallow the rest of the statement once it is on one line; a quoted value keeps its spaces.
 */
export function normaliseCondition(text: string): string {
  let out = "";
  let loose = "";
  for (const part of text.split(QUOTED_OR_COMMENT)) {
    if (part.startsWith("--")) {
      loose += " ";
    } else if (/^['"`]/.test(part)) {
      out += loose.replace(/\s+/g, " ") + part;
      loose = "";
    } else {
      loose += part;
    }
  }
  return (out + loose.replace(/\s+/g, " ")).trim();
}

/** A quoted value (escapes kept) or a `--` comment to the end of its line, in reading order. */
const QUOTED_OR_COMMENT = /('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|--[^\n]*)/;

/** The plan conditions a count reads: every one but a batch's period bound, normalised, sorted. */
export function countedConditions(
  conditions: readonly Readonly<{ text: string; kind: string }>[],
): string[] {
  return conditions
    .filter((condition) => condition.kind !== "period")
    .map((condition) => normaliseCondition(condition.text))
    .toSorted();
}

/** The window over the conversations view: a conversation is in it when its last trace is. */
const CONVERSATION_WINDOW_BOUND =
  `LastTraceAt >= {${FROM_PARAMETER}:DateTime64(3)} ` +
  `AND LastTraceAt < {${TO_PARAMETER}:DateTime64(3)}`;

/** The WHERE of an estimate statement: each condition in parentheses, then the window. */
function whereOf(conditions: readonly string[], bound = WINDOW_BOUND): string {
  return [...conditions.map((condition) => `(${condition})`), bound].join(" AND ");
}

/** The view a draft's conditions read: a statement over conversations names its columns. */
export type EstimateView = "traces" | "conversations";

export function estimateViewOf(query: string): EstimateView {
  return readsConversationsView(query) ? "conversations" : "traces";
}

/** The traces in the window of the conversations a conversations-view draft matches. */
function tracesOfMatchedConversations({
  conditions,
  select,
}: {
  conditions: readonly string[];
  select: string;
}): string {
  const conversation = TRACE_CONVERSATION_ID_CLICKHOUSE_EXPRESSION;
  const matched = `SELECT ConversationId FROM conversations WHERE ${whereOf(conditions, CONVERSATION_WINDOW_BOUND)}`;
  return `SELECT ${select} FROM traces WHERE ${WINDOW_BOUND} AND ${conversation} IN (${matched})`;
}

/** Every trace in the window: the project's traffic. */
export function trafficStatement(): string {
  return `SELECT TraceId FROM traces WHERE ${WINDOW_BOUND}`;
}

/**
 * A batch draft is judged with a nominal schedule: the estimate counts over its own window, so
 * the schedule the editor will ask for does not change the count.
 */
export const BATCH_DESCRIBE_SCHEDULE = { cron: "0 0 * * *", timezone: "UTC", windowDays: 1 };

/** The level a draft is counted at: a batch over conversations judges conversations. */
export function estimateCountLevelOf({
  level,
  query,
}: {
  level: "trace" | "conversation" | "batch";
  query: string;
}): "trace" | "conversation" | "batch" {
  return level === "batch" && readsConversationsView(query) ? "conversation" : level;
}

/**
 * The rows a draft judges in the window: its traces, or at conversation level one row per
 * conversation with a matching trace. The draft's own SELECT is left out: a count needs none.
 */
export function matchStatement({
  conditions,
  level,
  view = "traces",
}: {
  conditions: readonly string[];
  level: "trace" | "conversation" | "batch";
  view?: EstimateView;
}): string {
  if (view === "conversations") {
    return `SELECT TraceId, ConversationId FROM conversations WHERE ${whereOf(conditions, CONVERSATION_WINDOW_BOUND)}`;
  }
  if (level !== "conversation") return `SELECT TraceId FROM traces WHERE ${whereOf(conditions)}`;
  const conversation = TRACE_CONVERSATION_ID_CLICKHOUSE_EXPRESSION;
  return (
    `SELECT any(TraceId) AS TraceId FROM traces WHERE ${whereOf(conditions)} ` +
    `AND ${conversation} != '' GROUP BY ${conversation}`
  );
}

/** The first matches whose size a call is measured on: traces, never a view's grouped rows. */
export function sampleStatement({
  conditions,
  view,
}: {
  conditions: readonly string[];
  view: EstimateView;
}): string {
  return view === "conversations"
    ? tracesOfMatchedConversations({ conditions, select: "TraceId" })
    : matchStatement({ conditions, level: "trace" });
}

/**
 * Every trace in the window of the conversations a conversation-level draft matches: a call
 * reads the whole conversation, so the turns per conversation scale what one call sends.
 */
export function conversationTurnsStatement({
  conditions,
  view = "traces",
}: {
  conditions: readonly string[];
  view?: EstimateView;
}): string {
  if (view === "conversations")
    return tracesOfMatchedConversations({ conditions, select: "TraceId" });
  const conversation = TRACE_CONVERSATION_ID_CLICKHOUSE_EXPRESSION;
  return (
    `SELECT TraceId FROM traces WHERE ${WINDOW_BOUND} AND ${conversation} IN ` +
    `(SELECT ${conversation} FROM traces WHERE ${whereOf(conditions)} AND ${conversation} != '')`
  );
}

/** The turns a matched conversation holds, or that the count reached its limit. */
export type ConversationTurns =
  | Readonly<{ kind: "average"; perConversation: number }>
  | Readonly<{ kind: "saturated" }>;

/**
 * The traces a matched conversation holds on average, at least one. A count that reached its
 * limit stops short of the real total, so it gives no average.
 */
export function turnsPerConversation({
  turns,
  conversations,
}: {
  turns: number;
  conversations: number;
}): ConversationTurns {
  if (turns > ESTIMATE_MATCH_COUNT_LIMIT) return { kind: "saturated" };
  if (conversations <= 0 || turns <= conversations) return { kind: "average", perConversation: 1 };
  return { kind: "average", perConversation: turns / conversations };
}

/**
 * The draft's variables over its matches, for a page pass that keeps only the sampled ids: what
 * one call would send. A draft with no variables sends the trace's captured input and output.
 */
export function sizingStatement({
  conditions,
  variables,
  view = "traces",
}: {
  conditions: readonly string[];
  variables: readonly string[];
  view?: EstimateView;
}): string {
  // Over conversations a call reads each turn's text; the turns count scales one trace's size.
  if (view === "conversations") {
    const select = `TraceId, ${CAPTURED_TEXT}, ${mediaColumnsOf([])}`;
    return tracesOfMatchedConversations({ conditions, select });
  }
  const selected = variables.length > 0 ? variables.join(", ") : CAPTURED_TEXT;
  const columns = `TraceId, ${selected}, ${mediaColumnsOf(variables)}`;
  return `SELECT ${columns} FROM traces WHERE ${whereOf(conditions)}`;
}

const CAPTURED_TEXT = "CapturedInput AS input, CapturedOutput AS output";
const INPUT_MEDIA_COLUMN = "online_estimate_input_media";
const OUTPUT_MEDIA_COLUMN = "online_estimate_output_media";

/**
 * The stored files a judge reads beside the variables: those of the captured text a variable
 * selects, or of both when none selects either, since a readable trace names its files.
 */
function mediaColumnsOf(variables: readonly string[]): string {
  const hasInput = variables.some((text) => text.includes("CapturedInput"));
  const hasOutput = variables.some((text) => text.includes("CapturedOutput"));
  const input = `Attributes['${RESERVED_INPUT_MEDIA_REFS}'] AS ${INPUT_MEDIA_COLUMN}`;
  const output = `Attributes['${RESERVED_OUTPUT_MEDIA_REFS}'] AS ${OUTPUT_MEDIA_COLUMN}`;
  if (hasInput === hasOutput) return `${input}, ${output}`;
  return hasInput ? input : output;
}

/** The images and audio clips one call carries, on average. */
export type EstimateMedia = Readonly<{ images: number; clips: number }>;

/** The average images and clips of the sampled rows, one file named twice in a row counted once. */
export function averageRowMedia(rows: readonly Readonly<Record<string, unknown>>[]): EstimateMedia {
  if (rows.length === 0) return { images: 0, clips: 0 };
  const files = rows.flatMap((row) => {
    const named = [row[INPUT_MEDIA_COLUMN], row[OUTPUT_MEDIA_COLUMN]].flatMap((refs) =>
      typeof refs === "string" ? parseMediaRefs(refs) : [],
    );
    return [...new Map(named.map((ref) => [ref.url, ref.kind])).values()];
  });
  const averageOf = (kind: string) => files.filter((file) => file === kind).length / rows.length;
  return { images: averageOf("image"), clips: averageOf("audio") };
}

/** What a viewer may see, as one stable string: a count never crosses to a viewer who sees less. */
export function protectionsFingerprint(protections: LangWatchQLProtections): string {
  return JSON.stringify([
    protections.canSeeCosts ?? null,
    protections.canSeeCapturedInput ?? null,
    protections.canSeeCapturedOutput ?? null,
    // An unnamed category reads as visible, as the LangWatchQL gates read it.
    protections.contentCategories?.tools?.canSee !== false,
    protections.contentCategories?.restricted?.canSee !== false,
    [...protections.catalogue.permissions].toSorted(),
    [...(protections.hiddenAttributes ?? [])].toSorted(),
  ]);
}

/** The person who asked, or the key where no person owns it; none for a key with no id. */
export function estimateAskersOf(by: OnlineEvaluationReader): string[] {
  if ("id" in by) return [by.id];
  const { credential } = by;
  switch (credential.kind) {
    case "apiKey":
      return [credential.userId ?? credential.apiKeyId];
    case "cliAccessToken":
      return [credential.userId];
    case "legacyProjectKey":
      return [];
  }
}

/** One cache key from its parts, hashed so a long WHERE never becomes a long key. */
export function estimateCacheKey(parts: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** A bounded count over a window as a daily figure. */
export function dailyOf({
  count,
  limit,
  days,
}: {
  count: number;
  limit: number;
  days: number;
}): Readonly<{ perDay: number; isAtLeast: boolean }> {
  const isAtLeast = count > limit;
  return { perDay: Math.min(count, limit) / days, isAtLeast };
}

/**
 * A daily figure cut to the share of checked matches that met the draft's kept conditions. It is a
 * minimum when the count it scales is one, or when none met and matches were left unchecked. None
 * met with every match checked is zero, however many there are.
 */
export function meetingConditions({
  matched,
  count,
  met,
  checked,
}: {
  matched: Readonly<{ perDay: number; isAtLeast: boolean }>;
  count: number;
  met: number;
  checked: number;
}): Readonly<{ perDay: number; isAtLeast: boolean }> {
  if (checked === 0) return matched;
  if (met === 0) return { perDay: 0, isAtLeast: checked < count };
  return { ...matched, perDay: matched.perDay * (met / checked) };
}

/** Read beside the variables, never sent as text. */
const UNSIZED_COLUMNS = new Set(["TraceId", INPUT_MEDIA_COLUMN, OUTPUT_MEDIA_COLUMN]);

/** The average bytes the variable columns of one sampled row carry. */
export function averageRowBytes(rows: readonly Readonly<Record<string, unknown>>[]): number {
  if (rows.length === 0) return 0;
  const total = rows.reduce((sum, row) => {
    const bytes = Object.entries(row)
      .filter(([column]) => !UNSIZED_COLUMNS.has(column))
      .reduce((rowSum, [, value]) => rowSum + bytesOf(value), 0);
    return sum + Math.min(bytes, ESTIMATE_ROW_BYTES_CAP);
  }, 0);
  return Math.round(total / rows.length);
}

const MEDIA_COLUMN_OF = new Map([
  ["input", INPUT_MEDIA_COLUMN],
  ["output", OUTPUT_MEDIA_COLUMN],
]);

/** Whether a row holds files for its input or output, which count as a value without text. */
function hasFilesOf({ name, row }: { name: string; row: Readonly<Record<string, unknown>> }) {
  const refs = row[MEDIA_COLUMN_OF.get(name) ?? ""];
  return typeof refs === "string" && parseMediaRefs(refs).length > 0;
}

/** The variables most sampled rows hold a value of, on which a prompt's conditions are priced. */
export function usuallyFilledOf({
  rows,
  names,
}: {
  rows: readonly Readonly<Record<string, unknown>>[];
  names: readonly string[];
}): string[] {
  return names.filter((name) => {
    const filled = rows.filter(
      (row) =>
        !Object.hasOwn(row, name) ||
        hasPromptValue({ name, data: row }) ||
        hasFilesOf({ name, row }),
    );
    return filled.length * 2 >= rows.length;
  });
}

function bytesOf(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return Buffer.byteLength(text ?? "", "utf8");
}
