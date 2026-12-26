/**
 * What an online evaluation's query fields may say together, and what its statement may say,
 * before a match plan is derived from them. Pure; the service asks analytics for the statement's
 * description. ADR-235.
 */
import type {
  LangWatchQLCondition,
  LangWatchQLExpression,
  LangWatchQLSelection,
  LangWatchQLStatementDescription,
  LangWatchQLStatementIssue,
} from "@langwatch/analytics-contract";
import {
  deriveMonitorMatchPlan,
  MONITOR_PERIOD_PARAMETERS,
  monitorEndRuleSchema,
  monitorScheduleSchema,
  type Monitor,
  type MonitorEndRule,
  type MonitorMatchPlan,
  type MonitorQueryIssue,
  type MonitorQueryLevel,
  type MonitorSchedule,
  type MonitorStoredQuerySetting,
} from "@langwatch/monitor-contract";

/** The fields an online evaluation's query is made of, as they stand after a write. */
export type MonitorQueryState = Readonly<{
  level: MonitorQueryLevel;
  query: string | null;
  endRule: MonitorEndRule | null;
  schedule: MonitorSchedule | null;
  dailyCapUsd: number | null;
}>;

/** The query fields a reader without release_online_evaluations_editor never sees. */
export const MONITOR_QUERY_FIELDS = [
  "query",
  "endRule",
  "schedule",
  "dailyCapUsd",
  "matchPlan",
] as const satisfies readonly (keyof Monitor)[];

/** A query field written, or read back, without release_online_evaluations_editor. */
export function queryFieldUnavailableIssue(field: MonitorQueryIssue["field"]): MonitorQueryIssue {
  return {
    field,
    code: "query_fields_unavailable",
    message: "Online evaluation queries are not available on this project yet.",
  };
}

/** The view a trace- or batch-level statement reads, and the one an end condition reads. */
export const MONITOR_QUERY_VIEW = "traces";

/** The view a conversation-level statement reads: one row per conversation (ADR-260). */
export const MONITOR_CONVERSATION_QUERY_VIEW = "conversations";

/** The view a statement at this level reads. */
export function monitorQueryViewOf(level: MonitorQueryLevel): string {
  return level === "conversation" ? MONITOR_CONVERSATION_QUERY_VIEW : MONITOR_QUERY_VIEW;
}

/** Which level each setting belongs to, and what each level needs. */
export function monitorQuerySettingIssues(state: MonitorQueryState): MonitorQueryIssue[] {
  const issues: MonitorQueryIssue[] = [];
  if (state.schedule !== null && state.level !== "batch") {
    issues.push({
      field: "schedule",
      code: "schedule_needs_batch_level",
      message: "A schedule runs a batch. Set the level to batch, or send schedule as null.",
    });
  }
  if (state.level === "batch" && state.schedule === null) {
    issues.push({
      field: "schedule",
      code: "batch_level_needs_schedule",
      message: "A batch runs on a schedule. Send one, such as every Monday over the last 7 days.",
    });
  }
  if (state.level === "batch" && state.query === null) {
    issues.push({
      field: "query",
      code: "batch_level_needs_query",
      message: "A batch reads its rows with a query. Send one over traces.",
    });
  }
  if (state.endRule !== null && state.level !== "conversation") {
    issues.push({
      field: "endRule",
      code: "end_rule_needs_conversation_level",
      message: "An end rule says when a conversation ends. Set the level to conversation.",
    });
  }
  const { endRule } = state;
  if (endRule && !endRule.onEndedAttribute && !endRule.alsoEndsWhen && !endRule.quietMinutes) {
    issues.push({
      field: "endRule",
      code: "end_rule_never_ends",
      message:
        "Say how a conversation ends: on langwatch.conversation.ended, on a condition, or after quiet minutes.",
    });
  }
  return issues;
}

/** How a monitor at this level may run: a batch runs on its schedule, never as a guardrail. */
export function monitorExecutionModeIssues(input: {
  level: MonitorQueryLevel;
  executionMode: Monitor["executionMode"] | undefined;
}): MonitorQueryIssue[] {
  if (input.level !== "batch" || input.executionMode !== "AS_GUARDRAIL") return [];
  return [
    {
      field: "level",
      code: "batch_level_not_guardrail",
      message: "A batch runs on its schedule, not on each guarded request. Run it ON_MESSAGE.",
    },
  ];
}

/**
 * Why a statement is refused. When only the project's data privacy rules are in the way it says
 * so: an online evaluation reads as the project, so no member's own access helps.
 */
function refusalMessageOf(input: {
  field: "query" | "endRule";
  issue: LangWatchQLStatementIssue;
}): string {
  const { field, issue } = input;
  const missingGates = issue.missingGates ?? [];
  const isContentOnly = missingGates.every((gate) => gate === "input" || gate === "output");
  if (missingGates.length === 0 || !isContentOnly) return issue.message;
  const reader = field === "query" ? "query" : "condition";
  return (
    `This ${reader} reads captured ${missingGates.join(" and ")}, which this project's data ` +
    "privacy rules hide from online evaluations. Ask a project admin to change the rule in " +
    "Settings > Data privacy."
  );
}

/** What a described statement may say for the level it runs at. */
export function monitorStatementIssues(input: {
  field: "query" | "endRule";
  level: MonitorQueryLevel;
  description: LangWatchQLStatementDescription;
}): MonitorQueryIssue[] {
  const { field, level, description } = input;
  if (!description.valid) {
    return description.issues.map((issue) => ({
      field,
      code: issue.code,
      message: refusalMessageOf({ field, issue }),
      ...(issue.at ? { at: issue.at } : {}),
    }));
  }
  const issues = viewIssues({ field, level, view: description.view });
  if (description.hasLimit) {
    issues.push({
      field,
      code: "query_has_limit",
      message: "Leave LIMIT out: each run pages the rows it judges itself.",
    });
  }
  return [...issues, ...unboundParameterIssues({ field, level, description })];
}

/** A statement reading a view its level does not run over. */
function viewIssues({
  field,
  level,
  view: read,
}: {
  field: "query" | "endRule";
  level: MonitorQueryLevel;
  view: string;
}): MonitorQueryIssue[] {
  const view = field === "query" ? monitorQueryViewOf(level) : MONITOR_QUERY_VIEW;
  const atQuery = field === "query";
  // A batch item is a trace or a conversation: the view a batch reads says which (ADR-261).
  const isBatchView = atQuery && level === "batch" && read === MONITOR_CONVERSATION_QUERY_VIEW;
  if (read === view || isBatchView) return [];
  let message = `An online evaluation at this level reads FROM ${view}.`;
  if (atQuery && level === "conversation") {
    message = `A conversation-level online evaluation reads FROM ${view}.`;
  } else if (atQuery && level === "batch") {
    message = `A batch-level online evaluation reads FROM ${view} or FROM ${MONITOR_CONVERSATION_QUERY_VIEW}.`;
  }
  return [{ field, code: "query_view_unsupported", message }];
}

/** The statement's parameters nothing binds when it runs: the period binds only a batch query. */
function unboundParameterIssues(input: {
  field: "query" | "endRule";
  level: MonitorQueryLevel;
  description: Extract<LangWatchQLStatementDescription, { valid: true }>;
}): MonitorQueryIssue[] {
  const { field, level, description } = input;
  return description.parameters.flatMap((parameter) => {
    const isPeriod = MONITOR_PERIOD_PARAMETERS.includes(parameter.name);
    if (isPeriod && level === "batch" && field === "query") return [];
    return [
      {
        field,
        code: "query_parameter_unbound",
        message: isPeriod
          ? `{${parameter.name}} binds only at batch level, to the scheduled window.`
          : `Nothing binds {${parameter.name}} when the evaluation runs. Write the value in the query.`,
      },
    ];
  });
}

const TRACE_ID_COLUMN = "TraceId";
const CONVERSATION_ID_COLUMN = "ConversationId";

const QUOTED_IDENTIFIER = /^([`"])([^`"]*)\1$/;

/**
 * The name a selection without an alias outputs: a quoted identifier as a whole, else the last
 * dotted part, so `conversations.ConversationId` outputs ConversationId.
 */
function outputNameOf(text: string): string {
  const trimmed = text.trim();
  if (QUOTED_IDENTIFIER.test(trimmed)) return trimmed.replace(QUOTED_IDENTIFIER, "$2");
  return (trimmed.split(".").at(-1) ?? "").replace(QUOTED_IDENTIFIER, "$2");
}

/** Whether the statement outputs `column` as its own column, or every column with `*`. */
function outputsColumn(selections: readonly LangWatchQLSelection[], column: string): boolean {
  return selections.some(({ text, alias }) => {
    // An alias is the whole output name, dots included.
    if (alias !== null) return alias.replace(QUOTED_IDENTIFIER, "$2") === column;
    const name = outputNameOf(text);
    return name === column || name === "*";
  });
}

/**
 * A conversation end is checked by a page pass keyed by the end trace and its conversation, so a
 * conversation-level statement must output both. ADR-260.
 */
export function conversationStatementIssues(input: {
  level: MonitorQueryLevel;
  selections: readonly LangWatchQLSelection[];
}): MonitorQueryIssue[] {
  if (input.level !== "conversation") return [];
  const missing = [
    { column: TRACE_ID_COLUMN, code: "query_trace_id_missing", finds: "the conversation's end" },
    { column: CONVERSATION_ID_COLUMN, code: "query_conversation_id_missing", finds: "it" },
  ].filter(({ column }) => !outputsColumn(input.selections, column));
  return missing.map(({ column, code, finds }) => ({
    field: "query" as const,
    code,
    message: `Select ${column} as its own column: each run finds ${finds} by it.`,
  }));
}

const PERIOD_START = "dashboard_context_period_start";
const PERIOD_END = "dashboard_context_period_end";

/** Comparisons whose first argument is above the second, and those where it is below. */
const ABOVE = new Set(["greater", "greaterOrEquals"]);
const BELOW = new Set(["less", "lessOrEquals"]);

/** The conditions ANDed together, a parenthesised AND split as well; an OR stays one. */
function conjunctsOf(expression: LangWatchQLExpression): LangWatchQLExpression[] {
  return expression.kind === "call" && expression.name === "and"
    ? expression.arguments.flatMap(conjunctsOf)
    : [expression];
}

function readsColumn(expression: LangWatchQLExpression): boolean {
  if (expression.kind === "column") return true;
  return expression.kind === "call" && expression.arguments.some(readsColumn);
}

function readsParameter({
  expression,
  name,
}: {
  expression: LangWatchQLExpression;
  name: string;
}): boolean {
  if (expression.kind === "parameter") return expression.name === name;
  return (
    expression.kind === "call" &&
    expression.arguments.some((argument) => readsParameter({ expression: argument, name }))
  );
}

/** The column sides a conjunct puts above (`lower`) or below the bound parameter `name`. */
function boundSidesOf({
  conjunct,
  name,
  lower,
}: {
  conjunct: LangWatchQLExpression;
  name: string;
  lower: boolean;
}): string[] {
  if (conjunct.kind !== "call" || conjunct.arguments.length !== 2) return [];
  const [left, right] = conjunct.arguments as [LangWatchQLExpression, LangWatchQLExpression];
  const isBound = (side: LangWatchQLExpression) =>
    readsParameter({ expression: side, name }) && !readsColumn(side);
  const columnFirst = (lower ? ABOVE : BELOW).has(conjunct.name);
  const boundFirst = (lower ? BELOW : ABOVE).has(conjunct.name);
  const [column, bound] = columnFirst ? [left, right] : [right, left];
  if (!columnFirst && !boundFirst) return [];
  return readsColumn(column) && isBound(bound) ? [JSON.stringify(column)] : [];
}

/**
 * Whether the WHERE's own AND chain bounds one column from below by the period start and from
 * above by its end; a bound inside an OR, only in the SELECT or on two columns leaves it open.
 */
function isBoundedByWindow(conditions: readonly LangWatchQLCondition[]): boolean {
  const conjuncts = conditions.flatMap((condition) => conjunctsOf(condition.expression));
  const sidesOf = (name: string, lower: boolean) =>
    new Set(conjuncts.flatMap((conjunct) => boundSidesOf({ conjunct, name, lower })));
  const above = sidesOf(PERIOD_START, true);
  return [...sidesOf(PERIOD_END, false)].some((side) => above.has(side));
}

/**
 * A batch window pages its items by the `TraceId` the statement outputs (and a conversation's by
 * its `ConversationId`), and is bounded by the period parameters the runtime binds. ADR-261.
 */
export function batchStatementIssues(input: {
  level: MonitorQueryLevel;
  description: LangWatchQLStatementDescription;
}): MonitorQueryIssue[] {
  const { level, description } = input;
  if (level !== "batch" || !description.valid) return [];
  const columns = [
    TRACE_ID_COLUMN,
    ...(description.view === MONITOR_CONVERSATION_QUERY_VIEW ? [CONVERSATION_ID_COLUMN] : []),
  ];
  const issues: MonitorQueryIssue[] = columns
    .filter((column) => !outputsColumn(description.selections, column))
    .map((column) => ({
      field: "query",
      code: column === TRACE_ID_COLUMN ? "query_trace_id_missing" : "query_conversation_id_missing",
      message: `Select ${column} as its own column: each batch finds its items by it.`,
    }));
  if (!isBoundedByWindow(description.conditions)) {
    issues.push({
      field: "query",
      code: "batch_query_needs_period",
      message:
        "Bound the batch by its window: AND into the WHERE a column >= {dashboard_context_period_start:DateTime64(3)} and the same column < {dashboard_context_period_end:DateTime64(3)}.",
    });
  }
  return issues;
}

/**
 * A micro-batch run reads its matches back by the `TraceId` the statement outputs, so a plan in
 * that mode, or any deterministic check (which always runs there), must output it. ADR-246, 247.
 */
export function microbatchStatementIssues(input: {
  mode: MonitorMatchPlan["mode"];
  selections: readonly LangWatchQLSelection[];
  isDeterministic?: boolean;
}): MonitorQueryIssue[] {
  if (input.mode !== "microbatch" && !input.isDeterministic) return [];
  if (outputsColumn(input.selections, TRACE_ID_COLUMN)) return [];
  return [
    {
      field: "query",
      code: "query_trace_id_missing",
      message: `Select ${TRACE_ID_COLUMN} as its own column: each run finds its matches by it.`,
    },
  ];
}

/** The query settings that are stored JSON, each with the schema this release reads it with. */
export const MONITOR_STORED_QUERY_SETTINGS = [
  { field: "endRule", schema: monitorEndRuleSchema },
  { field: "schedule", schema: monitorScheduleSchema },
] as const;

/** Which stored settings are set but not readable by this release. */
export function unreadableQuerySettings(
  stored: Readonly<Record<MonitorStoredQuerySetting, unknown>>,
): MonitorStoredQuerySetting[] {
  return MONITOR_STORED_QUERY_SETTINGS.filter(
    ({ field, schema }) =>
      stored[field] !== null && stored[field] !== undefined && !schema.validate(stored[field]),
  ).map(({ field }) => field);
}

/** Why a write or a copy is refused over a stored setting this release cannot read. */
export function unreadableQuerySettingIssue(field: MonitorStoredQuerySetting): MonitorQueryIssue {
  return {
    field,
    code: "query_setting_unreadable",
    message: `This online evaluation's ${field} was saved by a newer release this one cannot read. Send it again to edit or copy the evaluation.`,
  };
}

/** What may sit between an end condition's conjuncts: AND, whitespace and parentheses. */
const CONJUNCT_GAP = /^[\s()]*(?:and)?[\s()]*$/i;

/**
 * Refuses an end condition that carries more than its WHERE, such as `1 = 1 GROUP BY TraceId`:
 * once the described conjuncts are taken out of the text in order, only AND may be left.
 */
export function endConditionIssues(input: {
  condition: string;
  description: LangWatchQLStatementDescription;
}): MonitorQueryIssue[] {
  if (!input.description.valid) return [];
  let rest = input.condition;
  const gaps: string[] = [];
  for (const { text } of input.description.conditions) {
    const at = text === "" ? -1 : rest.indexOf(text);
    if (at < 0) return [notSingleCondition()];
    gaps.push(rest.slice(0, at));
    rest = rest.slice(at + text.length);
  }
  gaps.push(rest);
  return gaps.every((gap) => CONJUNCT_GAP.test(gap)) ? [] : [notSingleCondition()];
}

function notSingleCondition(): MonitorQueryIssue {
  return {
    field: "endRule",
    code: "end_condition_not_single",
    message:
      "Write alsoEndsWhen as one condition over traces, with no GROUP BY, ORDER BY or LIMIT.",
  };
}

/** The statement an end rule's condition is checked as: one condition over traces. */
export function endConditionStatement(condition: string): string {
  return `SELECT TraceId FROM ${MONITOR_QUERY_VIEW} WHERE ${condition}`;
}

/** The plan of a draft with no statement to describe: nothing to match on. */
export function emptyPlanFor(state: MonitorQueryState): MonitorMatchPlan {
  return deriveMonitorMatchPlan({
    level: state.level,
    conditions: [],
    selections: [],
    endRule: state.endRule,
    endConditions: [],
  });
}
