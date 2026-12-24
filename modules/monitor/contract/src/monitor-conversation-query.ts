/**
 * Which stored online evaluations run their query at conversation level: a thread-level monitor
 * with a current conversation-end plan, whose outer FROM reads the conversations view. Shared so
 * every reader answers as the run does. ADR-260.
 */
import { MONITOR_MATCH_PLAN_VERSION, type MonitorMatchPlan } from "./monitor-query.ts";
import type { MonitorWithEvaluator } from "./monitor.ts";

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
