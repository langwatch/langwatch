/**
 * What an online evaluation's query fields may say together, and what its statement may say,
 * before a match plan is derived from them. Pure; the service asks analytics for the statement's
 * description. ADR-235.
 */
import type {
  LangWatchQLSelection,
  LangWatchQLStatementDescription,
} from "@langwatch/analytics-contract";
import {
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

/** The query fields a reader without release_online_evaluations_foundations never sees. */
export const MONITOR_QUERY_FIELDS = [
  "query",
  "endRule",
  "schedule",
  "dailyCapUsd",
  "matchPlan",
] as const satisfies readonly (keyof Monitor)[];

/** The view an online evaluation's statement reads. */
export const MONITOR_QUERY_VIEW = "traces";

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
      message: issue.message,
      ...(issue.at ? { at: issue.at } : {}),
    }));
  }
  const issues: MonitorQueryIssue[] = [];
  if (description.view !== MONITOR_QUERY_VIEW) {
    issues.push({
      field,
      code: "query_view_unsupported",
      message: `An online evaluation reads FROM ${MONITOR_QUERY_VIEW}.`,
    });
  }
  if (description.hasLimit) {
    issues.push({
      field,
      code: "query_has_limit",
      message: "Leave LIMIT out: each run pages the rows it judges itself.",
    });
  }
  for (const parameter of description.parameters) {
    const isPeriod = MONITOR_PERIOD_PARAMETERS.includes(parameter.name);
    if (isPeriod && level === "batch" && field === "query") continue;
    issues.push({
      field,
      code: "query_parameter_unbound",
      message: isPeriod
        ? `{${parameter.name}} binds only at batch level, to the scheduled window.`
        : `Nothing binds {${parameter.name}} when the evaluation runs. Write the value in the query.`,
    });
  }
  return issues;
}

const TRACE_ID_COLUMN = "TraceId";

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
  const outputsTraceId = input.selections.some(
    ({ text, alias }) =>
      alias === TRACE_ID_COLUMN || (alias === null && (text === TRACE_ID_COLUMN || text === "*")),
  );
  if (outputsTraceId) return [];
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
