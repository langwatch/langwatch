/**
 * A conversation-level online evaluation's pure rules: which monitors run it, how an arriving
 * trace or a quiet end is queued, the end check statement and the judged mark's key. ADR-260.
 */
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import {
  MONITOR_MATCH_PLAN_VERSION,
  monitorEndRuleSchema,
  type MonitorEndRule,
  type MonitorMatchPlan,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";

/** The reserved span attribute a client sets on the trace that ends its conversation. */
export const CONVERSATION_ENDED_ATTRIBUTE = "langwatch.conversation.ended";
/** How far before the earliest queued end a conversation page pass's window opens. */
export const CONVERSATION_WINDOW_LEAD_MS = 7 * 24 * 60 * 60 * 1000;
/** How long the judged mark of one end is held. */
export const CONVERSATION_MARK_LOOKBACK_DAYS = 30;
export const CONVERSATION_MARK_TTL_MS = CONVERSATION_MARK_LOOKBACK_DAYS * 24 * 60 * 60 * 1000;

/** Why a conversation-level run judged nothing, as the dropped or skipped run records it. */
export const CONVERSATION_SKIP = {
  noConversation:
    "The trace belongs to no conversation, so a conversation-level evaluation skips it",
  quietOnly: "The conversation ends only after its quiet minutes, so an arriving trace waits",
  arrivalQueued: "Queued for the one-minute micro-batch to check whether it ended the conversation",
  endQueued: "Queued for the one-minute micro-batch to check the ended conversation",
  arrivalWithoutEditor: "Conversation end checks read release_online_evaluations_editor",
  judged: "The conversation was already judged at this end",
  arrivalMoved:
    "The online evaluation no longer runs a conversation-level query, so a conversation check is dropped",
  oldQuery:
    "The online evaluation was saved before conversation-level queries read FROM conversations; save it again",
} as const;

/** `FROM conversations`, read only after comments and string literals are taken out. */
const READS_CONVERSATIONS = /\bfrom\s+conversations(?!\w)/i;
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

/** A monitor whose conversation level runs its query: stored as thread, with a current plan. */
export type ConversationMonitor = Pick<MonitorWithEvaluator, "level" | "endRule"> & {
  query: string;
  matchPlan: MonitorMatchPlan;
};

export function runsAtConversationLevel(
  monitor: Pick<MonitorWithEvaluator, "query" | "matchPlan" | "level" | "endRule">,
): monitor is ConversationMonitor {
  return (
    !!monitor.query &&
    !!monitor.matchPlan &&
    monitor.level === "thread" &&
    monitor.matchPlan.mode === "conversation_end" &&
    monitor.matchPlan.version === MONITOR_MATCH_PLAN_VERSION
  );
}

/**
 * Whether an evaluation's results count only the latest run of each conversation: every
 * thread-level one, since each run judges the whole thread as it stood.
 */
export function countsLatestPerConversation(monitor: Pick<MonitorWithEvaluator, "level">): boolean {
  return monitor.level === "thread";
}

/**
 * Whether a stored statement's outer FROM reads the conversations view; a nested query does not
 * count. Saving checks the parsed view; a statement saved before the view existed cannot name it.
 */
export function readsConversationsView(query: string): boolean {
  let depth = 0;
  let outer = "";
  for (const char of unquotedOf(query)) {
    if (char === "(") depth += 1;
    if (depth === 0) outer += char;
    if (char === ")") depth = Math.max(0, depth - 1);
  }
  return READS_CONVERSATIONS.test(outer);
}

/** How an arriving trace ends its conversation: by a statement the end check runs, or never. */
export type ConversationEndCheck =
  | Readonly<{ endsOnArrival: false }>
  | Readonly<{ endsOnArrival: true; statement: string }>;

/** The end check over queued arrivals, built from the stored end rule alone, never the query. */
export function conversationEndCheckOf(stored: unknown): ConversationEndCheck {
  const parsed = monitorEndRuleSchema.safeParse(stored);
  if (!parsed.success) return { endsOnArrival: false };
  const endRule: MonitorEndRule = parsed.data;
  const ends = [
    ...(endRule.onEndedAttribute
      ? [
          `TraceId IN (SELECT TraceId FROM spans WHERE SpanAttributes['${CONVERSATION_ENDED_ATTRIBUTE}'] = 'true')`,
        ]
      : []),
    ...(endRule.alsoEndsWhen ? [endRule.alsoEndsWhen] : []),
  ];
  if (ends.length === 0) return { endsOnArrival: false };
  const where = ends.map((end) => `(${end})`).join(" OR ");
  return { endsOnArrival: true, statement: `SELECT TraceId FROM traces WHERE ${where}` };
}

/** Whether a command for a conversation-level monitor is its quiet end rather than an arrival. */
export function isQuietEnd(data: ExecuteEvaluationCommandData): boolean {
  return data.conversation?.stage !== "arrival" && (data.threadIdleTimeout ?? 0) > 0;
}

/** The command as the conversation's end, so the micro-batch checks it with a page pass. */
export function asConversationEnd(
  data: ExecuteEvaluationCommandData,
): ExecuteEvaluationCommandData {
  return { ...data, conversation: { stage: "ended" } };
}

/** The micro-batch slot of a conversation's end, apart from an arrival of the same trace. */
export function conversationEndSlotOf(traceId: string): string {
  return `end:${traceId}`;
}

/** The judged mark of one end: per evaluation, conversation and end trace (ADR-260 decision 5). */
export function conversationMarkKey(input: {
  projectId: string;
  monitorId: string;
  conversationId: string;
  endTraceId: string;
}): string {
  return `${input.projectId}:${input.monitorId}:${input.conversationId}:${input.endTraceId}`;
}

/** The window a conversation pass reads: a week before the earliest queued end. */
export function conversationWindowOf(
  ends: readonly Readonly<{ data: Pick<ExecuteEvaluationCommandData, "occurredAt"> }>[],
): { fromMs: number } {
  const earliest = Math.min(...ends.map((end) => end.data.occurredAt));
  return { fromMs: earliest - CONVERSATION_WINDOW_LEAD_MS };
}
