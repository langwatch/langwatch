/**
 * What testing an unsaved online evaluation reads and answers, pure: the window, the checks on
 * the draft's statement, a trace's variables and the answer row a verdict becomes. ADR-244.
 */
import type {
  LangWatchQLPassKeyColumn,
  LangWatchQLPassWindow,
  LangWatchQLSelection,
  LangWatchQLTimeWindow,
} from "@langwatch/analytics-contract";
import {
  evaluatorResultErrorTextOf,
  redactedText,
  type EvaluationDispatchData,
  type OnlineEvaluationTestResult,
  type OnlineEvaluationTestTrace,
  type OnlineEvaluationTestWindow,
} from "@langwatch/evaluation-contract";
import { isLlmJudgeEvaluator, type SingleEvaluationResult } from "@langwatch/evaluator-contract";
import {
  monitorScheduleSchema,
  readsConversationsView,
  type MonitorMatchPlan,
  type MonitorQueryIssue,
  type MonitorSchedule,
} from "@langwatch/monitor-contract";
import { Temporal } from "@langwatch/time";

import { batchTimeWindowOf, getLatestClosedBatchWindow } from "./evaluation-batch.rules.ts";
import type { JudgeTraceMedia } from "./evaluation-judge-media-scan.rules.ts";

/** How far back a test looks for traces its query matches. */
export const DRAFT_TEST_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** How long one test may run, reads and evaluator calls together. */
export const DRAFT_TEST_DEADLINE_MS = 60_000;
/** How many evaluator calls one test runs at once: 50 fit the deadline at 12 seconds a call. */
export const DRAFT_TEST_CONCURRENCY = 10;
/** How many traces of its window a topic clustering draft's test groups. */
export const DRAFT_TOPIC_TEST_TRACES = 100;
/** How many key pages a test reads when rows repeat a trace, before it stops looking. */
export const DRAFT_TEST_KEY_PAGES = 3;

const TRACE_ID_COLUMN = "TraceId";

/** The issues that keep a described statement from being tested, none when it can be. */
export function draftTestIssues({
  selections,
  plan,
  hasMappings,
}: {
  selections: readonly LangWatchQLSelection[];
  plan: MonitorMatchPlan;
  /** Whether the draft's own mappings feed the judge while the query selects no variable. */
  hasMappings: boolean;
}): MonitorQueryIssue[] {
  const issues: MonitorQueryIssue[] = [];
  const selectsTraceId = selections.some(
    (selection) => unquoted(selection.alias ?? selection.text) === TRACE_ID_COLUMN,
  );
  if (!selectsTraceId) {
    issues.push({
      field: "query",
      code: "trace_id_not_selected",
      message: "Select TraceId, so each row names the trace it was read from.",
    });
  }
  if (plan.variables.length === 0 && !hasMappings) {
    issues.push({
      field: "query",
      code: "no_variables",
      message: "Select at least one variable with a name, such as CapturedInput AS input.",
    });
  }
  return issues;
}

/** An identifier as the statement names it, without the backticks or quotes around it. */
function unquoted(identifier: string): string {
  return identifier.trim().replace(/^([`"])(.*)\1$/, "$2");
}

/** The variables one row of the page pass holds, by the names the query selects them as. */
export function draftVariablesOf({
  row,
  plan,
}: {
  row: Readonly<Record<string, unknown>> | undefined;
  plan: MonitorMatchPlan;
}): Record<string, unknown> {
  return Object.fromEntries(
    plan.variables.map((variable) => [variable.name, row?.[variable.name]]),
  );
}

/** The distinct trace ids of a keys pass, in the order they came. */
export function draftTraceIdsOf(rows: readonly Record<string, unknown>[]): string[] {
  return [...new Set(rows.map((row) => String(row[TRACE_ID_COLUMN])))];
}

/** The key a conversation-level keys pass also reads: the conversation each trace belongs to. */
export const DRAFT_CONVERSATION_KEY = "ConversationId" satisfies LangWatchQLPassKeyColumn;

/** Each trace's conversation, from the rows of a keys pass that read it. */
export function draftConversationsOf(
  rows: readonly Record<string, unknown>[],
): Map<string, string> {
  const conversations = new Map<string, string>();
  for (const row of rows) {
    const conversation = row[DRAFT_CONVERSATION_KEY];
    if (typeof conversation === "string") {
      conversations.set(String(row[TRACE_ID_COLUMN]), conversation);
    }
  }
  return conversations;
}

/** The page pass's conversations for these traces, so it filters below the view's GROUP BY. */
export function draftConversationIdsOf(input: {
  traceIds: readonly string[];
  conversations: ReadonlyMap<string, string>;
}): { conversationIds?: string[] } {
  const ids = [...new Set(input.traceIds.flatMap((id) => input.conversations.get(id) ?? []))];
  return ids.length > 0 ? { conversationIds: ids } : {};
}

/**
 * The page pass's conversations: those the keys pass read for these traces. Where the statement
 * reads conversations, also those the member's listed rows name, which no keys pass read.
 */
export function draftPageConversationIdsOf(input: {
  level: string;
  wanted: readonly string[] | undefined;
  traceIds: readonly string[];
  conversations: ReadonlyMap<string, string>;
}): { conversationIds?: string[] } {
  const isGrouped = input.level === "conversation" || input.level === "batch";
  if (isGrouped && input.wanted !== undefined && input.wanted.length > 0) {
    const read = draftConversationIdsOf(input).conversationIds ?? [];
    return { conversationIds: [...new Set([...read, ...input.wanted])] };
  }
  return draftConversationIdsOf(input);
}

/** A matched trace a draft test judges, with the conversation it ends at conversation level. */
export type DraftTestTraceInput = Readonly<{
  traceId: string;
  conversationId?: string;
  variables: Record<string, unknown>;
  /** The input the draft's own mappings built, or the answer of a trace they build none for. */
  mapped?: MappedDraftInput;
  /** The files of the trace's input and output, for a draft that judges its query's variables. */
  traceMedia?: JudgeTraceMedia;
}>;

/** What the mappings of a draft whose query selects no variable give for one trace (ADR-274). */
export type MappedDraftInput =
  | Readonly<{
      kind: "data";
      data: EvaluationDispatchData;
      droppedCategories: string[];
      systemInstructions: string;
      /** The files of the trace's input and output, which its captured text leaves out. */
      traceMedia: JudgeTraceMedia;
    }>
  | Readonly<{ kind: "settled"; result: SingleEvaluationResult }>;

/** One trace's answer row: the verdict fields of a processed run, the reason of any other. */
export function draftTestTraceOf({
  result,
  ...input
}: DraftTestTraceInput & { result: SingleEvaluationResult }): OnlineEvaluationTestTrace {
  const { traceId, variables } = input;
  const conversation =
    input.conversationId === undefined ? {} : { conversationId: input.conversationId };
  const cost = result.status === "error" ? undefined : result.cost;
  const costUsd = cost?.currency.toUpperCase() === "USD" ? cost.amount : null;
  if (result.status !== "processed") {
    return {
      traceId,
      ...conversation,
      variables,
      status: result.status,
      passed: null,
      score: null,
      label: null,
      details:
        result.status === "error"
          ? evaluatorResultErrorTextOf(result)
          : redactedText(result.details ?? null),
      costUsd,
    };
  }
  return {
    traceId,
    ...conversation,
    variables,
    status: "processed",
    passed: result.passed ?? null,
    score: typeof result.score === "number" ? result.score : null,
    label: result.label ?? null,
    details: result.details ?? null,
    costUsd,
  };
}

/** What the rows cost together, or null when a judge answered one at a price not known: never 0. */
export function draftTestTotalOf({
  evaluatorType,
  groupingCostUsd,
  rows,
}: {
  evaluatorType: string;
  /** What a topic clustering draft's one call cost, which is the total whatever its rows say. */
  groupingCostUsd?: number | undefined;
  rows: readonly Pick<OnlineEvaluationTestTrace, "status" | "costUsd">[];
}): Pick<OnlineEvaluationTestResult, "totalCostUsd"> {
  if (groupingCostUsd !== undefined) return { totalCostUsd: groupingCostUsd };
  const isUnknown = rows.some(({ status, costUsd }) => status === "processed" && costUsd === null);
  if (isUnknown && isLlmJudgeEvaluator(evaluatorType)) return { totalCostUsd: null };
  return { totalCostUsd: rows.reduce((sum, { costUsd }) => sum + (costUsd ?? 0), 0) };
}

/** The answer of a call still running when the test's time ran out. */
export const TIMED_OUT: SingleEvaluationResult = {
  status: "error",
  error_type: "EvaluationTestTimedOut",
  details: "The test ran out of time while this was being judged.",
  traceback: [],
};

/** The error a trace gets when its texts alone are larger than a test can read. */
export const TOO_LARGE: SingleEvaluationResult = {
  status: "error",
  error_type: "EvaluationTestTraceTooLarge",
  details: "This trace's texts are larger than a test can read, so it was not judged.",
  traceback: [],
};

/** The skip a trace gets when the test's time ran out before its call started. */
export const OUT_OF_TIME: SingleEvaluationResult = {
  status: "skipped",
  details: "The test ran out of time before this was judged.",
};

/** The answer for a member without `cost:view`: every cost reads null, as on a trace (ADR-245). */
export function withoutCost(result: OnlineEvaluationTestResult): OnlineEvaluationTestResult {
  return {
    ...result,
    totalCostUsd: null,
    traces: result.traces.map((trace) => ({ ...trace, costUsd: null })),
  };
}

/** What a draft's passes read, and the window the member is shown as read. */
export type DraftReadBounds = Readonly<{
  /** A scoping window, or at batch level the period parameters. */
  bound: Readonly<{ window: LangWatchQLPassWindow } | { timeWindow: LangWatchQLTimeWindow }>;
  shown: Readonly<{ fromMs: number; toMs: number }>;
}>;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The period a member asked a test to read, cut to what the project still keeps. */
export type DraftAskedPeriod = Readonly<{
  fromMs: number;
  toMs: number;
  /** The project's retention in days when it cut the period short, else null. */
  cutToDays: number | null;
}>;

export function draftAskedPeriodOf({
  window,
  nowMs,
  keptDays,
}: {
  window: OnlineEvaluationTestWindow;
  nowMs: number;
  /** How many days the project keeps traces; 0 keeps them for good. */
  keptDays: number;
}): DraftAskedPeriod {
  const asked =
    "days" in window
      ? { fromMs: nowMs - window.days * DAY_MS, toMs: nowMs }
      : { fromMs: msOf(window.from), toMs: Math.min(msOf(window.to), nowMs) };
  const keptFromMs = keptDays > 0 ? nowMs - keptDays * DAY_MS : 0;
  if (asked.fromMs >= keptFromMs) return { ...asked, cutToDays: null };
  return { ...asked, fromMs: keptFromMs, cutToDays: keptDays };
}

function msOf(iso: string): number {
  return Temporal.Instant.from(iso).epochMilliseconds;
}

/** A batch draft with no schedule yet reads its latest closed day (ADR-261). */
const DRAFT_BATCH_SCHEDULE: MonitorSchedule = { cron: "0 0 * * *", timezone: "UTC" };

/** The schedule a batch draft is tested on: its own, or the UTC day when it has none yet. */
export function draftBatchScheduleOf(schedule: unknown): MonitorSchedule {
  const parsed = monitorScheduleSchema.safeParse(schedule);
  return parsed.success ? parsed.data : DRAFT_BATCH_SCHEDULE;
}

const NEWEST_READ_FIRST_MS = 24 * 60 * 60 * 1000;

/** Where a newest-first read starts: the window's last day, then the whole window. */
export function newestReadStartsOf({ fromMs, toMs }: DraftReadBounds["shown"]): number[] {
  const lastDay = toMs - NEWEST_READ_FIRST_MS;
  return lastDay > fromMs ? [lastDay, fromMs] : [fromMs];
}

/** A batch draft reads the latest closed window of its schedule, bound as the period parameters. */
export function draftBatchReadOf({
  schedule,
  nowMs,
  asked,
}: {
  schedule: MonitorSchedule;
  nowMs: number;
  /** The period the member picked, read as one in place of the latest closed one. */
  asked?: DraftAskedPeriod | undefined;
}): DraftReadBounds {
  const period =
    asked === undefined
      ? getLatestClosedBatchWindow({ schedule, nowMs })
      : { startMs: asked.fromMs, endMs: asked.toMs };
  return {
    bound: { timeWindow: batchTimeWindowOf(period) },
    shown: { fromMs: period.startMs, toMs: period.endMs },
  };
}

/** A conversation-level draft, or a batch one over the conversations view, keys by conversation. */
export function draftReadsByConversation({
  level,
  query,
}: {
  level: string;
  query: string;
}): boolean {
  return level === "conversation" || (level === "batch" && readsConversationsView(query));
}

/** The first `limit` matched traces, the listed ones among them even when they come later. */
export function draftSampleOf({
  ids,
  limit,
  includes,
}: {
  ids: readonly string[];
  limit: number;
  includes: readonly string[];
}): string[] {
  const chosen = new Set([...new Set([...includes, ...ids])].slice(0, limit));
  const matched = new Set(ids);
  return [...[...chosen].filter((id) => !matched.has(id)), ...ids.filter((id) => chosen.has(id))];
}
