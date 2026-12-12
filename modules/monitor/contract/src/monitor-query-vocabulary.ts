/**
 * The filter vocabulary of an online evaluation's query, recognised from the conditions
 * `AnalyticsApi.describeLangWatchQLStatement` returns, and the match plan derived from them.
 * Pure: the browser editor and the process share it. ADR-235.
 */
import type {
  LangWatchQLCondition,
  LangWatchQLExpression,
  LangWatchQLSelection,
} from "@langwatch/analytics-contract";

import type {
  MonitorConditionKind,
  MonitorConditionRunsOn,
  MonitorEndRule,
  MonitorMatchCondition,
  MonitorMatchPlan,
  MonitorMatchRead,
  MonitorQueryLevel,
} from "./monitor-query.ts";

/** The parameters a batch window binds; no other parameter has a value at run time. */
export const MONITOR_PERIOD_PARAMETERS: readonly string[] = [
  "dashboard_context_period_start",
  "dashboard_context_period_end",
];

/** Trace columns a plain-words editor compares against a literal. */
const TRACE_FIELDS: ReadonlySet<string> = new Set([
  "TraceName",
  "TotalDurationMs",
  "TotalCost",
  "SpanCount",
  "ContainsErrorStatus",
  "ContainsOKStatus",
  "SatisfactionScore",
  "TopicId",
  "SubTopicId",
  "SelectedPromptId",
  "LastUsedPromptId",
  "SourceType",
  "TotalPromptTokenCount",
  "TotalCompletionTokenCount",
]);

const COMPARISONS: ReadonlySet<string> = new Set([
  "equals",
  "notEquals",
  "less",
  "greater",
  "lessOrEquals",
  "greaterOrEquals",
]);
const CONTENT_COLUMNS: ReadonlySet<string> = new Set(["CapturedInput", "CapturedOutput"]);
const TEXT_SEARCHES: ReadonlySet<string> = new Set(["position", "positionCaseInsensitive"]);
const JSON_READS = /^JSONExtract(Float|Int|UInt|String|Bool|Raw)?$/;
const EVALUATION_FIELDS: ReadonlySet<string> = new Set(["Label", "Passed", "Score", "Status"]);

/** What one condition is, what it reads, and the monitor whose result it needs. */
export type MonitorRecognisedCondition = Readonly<{
  kind: MonitorConditionKind;
  reads: readonly MonitorMatchRead[];
  dependsOn: string | null;
}>;

function callOf(expression: LangWatchQLExpression | undefined, names: ReadonlySet<string>) {
  return expression?.kind === "call" && names.has(expression.name) ? expression : undefined;
}

function isColumn(expression: LangWatchQLExpression | undefined, names: ReadonlySet<string>) {
  return expression?.kind === "column" && names.has(expression.name);
}

function isLiteral(expression: LangWatchQLExpression | undefined): boolean {
  return expression?.kind === "literal";
}

function isStringLiteral(
  expression: LangWatchQLExpression | undefined,
): expression is Readonly<{ kind: "literal"; value: string }> {
  return expression?.kind === "literal" && typeof expression.value === "string";
}

/** `column <op> literal`, or `column IN (literals)`, with `left` deciding the column. */
function comparesToLiteral(
  expression: LangWatchQLExpression,
  left: (operand: LangWatchQLExpression | undefined) => boolean,
): boolean {
  const call = callOf(expression, new Set([...COMPARISONS, "in", "notIn"]));
  if (!call) return false;
  const [operand, value] = call.arguments;
  return left(operand) && isLiteral(value);
}

/** `Map['key']` on one of the named map columns. */
function mapAccess(names: ReadonlySet<string>) {
  return (expression: LangWatchQLExpression | undefined): boolean => {
    const call = callOf(expression, new Set(["arrayElement"]));
    return (
      call !== undefined && isColumn(call.arguments[0], names) && isStringLiteral(call.arguments[1])
    );
  };
}

/** `position[CaseInsensitive](Captured*, 'text') > 0`. */
function isTextContains(expression: LangWatchQLExpression): boolean {
  const call = callOf(expression, new Set(["greater"]));
  const search = callOf(call?.arguments[0], TEXT_SEARCHES);
  const zero = call?.arguments[1];
  return (
    search !== undefined &&
    isColumn(search.arguments[0], CONTENT_COLUMNS) &&
    isStringLiteral(search.arguments[1]) &&
    zero?.kind === "literal" &&
    zero.value === 0
  );
}

/** `JSONExtract*(Captured*, 'path', ...) <op> literal` on a span. */
function isSpanContentComparison(expression: LangWatchQLExpression): boolean {
  return comparesToLiteral(expression, (operand) => {
    if (operand?.kind !== "call" || !JSON_READS.test(operand.name)) return false;
    const [column, ...path] = operand.arguments;
    return isColumn(column, CONTENT_COLUMNS) && path.length > 0 && path.every(isLiteral);
  });
}

/** `TraceId IN (SELECT TraceId FROM <view> WHERE ...)`, or NOT IN. */
function traceIdSubquery(expression: LangWatchQLExpression, view: string) {
  const call = callOf(expression, new Set(["in", "notIn"]));
  const [operand, subquery] = call?.arguments ?? [];
  if (!isColumn(operand, new Set(["TraceId"])) || subquery?.kind !== "subquery") return undefined;
  if (subquery.view !== view || subquery.columns.join(",") !== "TraceId") return undefined;
  return subquery;
}

const CUSTOM: MonitorRecognisedCondition = { kind: "custom", reads: [], dependsOn: null };

/** A span subquery the vocabulary names, or custom. */
function recogniseSpan(expression: LangWatchQLExpression): MonitorRecognisedCondition {
  const subquery = traceIdSubquery(expression, "spans");
  if (!subquery || subquery.conditions.length === 0) return CUSTOM;
  let readsContent = false;
  for (const { expression: inner } of subquery.conditions) {
    if (isSpanContentComparison(inner) || isTextContains(inner)) {
      readsContent = true;
      continue;
    }
    const known =
      comparesToLiteral(inner, (operand) => isColumn(operand, new Set(["SpanName", "SpanKind"]))) ||
      comparesToLiteral(inner, mapAccess(new Set(["SpanAttributes"])));
    if (!known) return CUSTOM;
  }
  return {
    kind: "span",
    reads: readsContent ? ["spans", "span_content"] : ["spans"],
    dependsOn: null,
  };
}

/** An evaluation subquery naming the evaluator it reads, or custom. */
function recogniseEvaluation(expression: LangWatchQLExpression): MonitorRecognisedCondition {
  const subquery = traceIdSubquery(expression, "evaluations");
  if (!subquery) return CUSTOM;
  let dependsOn: string | null = null;
  for (const { expression: inner } of subquery.conditions) {
    const equals = callOf(inner, new Set(["equals"]));
    if (equals && isColumn(equals.arguments[0], new Set(["EvaluatorId"]))) {
      const evaluator = equals.arguments[1];
      if (!isStringLiteral(evaluator)) return CUSTOM;
      dependsOn = evaluator.value;
      continue;
    }
    if (!comparesToLiteral(inner, (operand) => isColumn(operand, EVALUATION_FIELDS))) {
      return CUSTOM;
    }
  }
  return dependsOn === null ? CUSTOM : { kind: "evaluation", reads: ["evaluations"], dependsOn };
}

function isPeriodBound(expression: LangWatchQLExpression): boolean {
  const call = callOf(expression, COMPARISONS);
  const [column, parameter] = call?.arguments ?? [];
  return (
    isColumn(column, new Set(["OccurredAt"])) &&
    parameter?.kind === "parameter" &&
    MONITOR_PERIOD_PARAMETERS.includes(parameter.name)
  );
}

/** Which vocabulary entry a condition over `traces` is; `custom` when it is none of them. */
export function recogniseMonitorCondition(
  expression: LangWatchQLExpression,
): MonitorRecognisedCondition {
  const plain = (kind: MonitorConditionKind, reads: MonitorMatchRead[]) => ({
    kind,
    reads,
    dependsOn: null,
  });
  if (isPeriodBound(expression)) return plain("period", []);
  if (comparesToLiteral(expression, mapAccess(new Set(["Attributes"])))) {
    return plain("attribute", ["trace"]);
  }
  if (comparesToLiteral(expression, (operand) => isColumn(operand, TRACE_FIELDS))) {
    return plain("trace_field", ["trace"]);
  }
  const has = callOf(expression, new Set(["has"]));
  if (has && isColumn(has.arguments[0], new Set(["Models"])) && isLiteral(has.arguments[1])) {
    return plain("model", ["trace"]);
  }
  if (isTextContains(expression)) return plain("text_contains", ["trace_content"]);
  const span = recogniseSpan(expression);
  return span.kind === "custom" ? recogniseEvaluation(expression) : span;
}

function runsOnFor(level: MonitorQueryLevel, kind: MonitorConditionKind): MonitorConditionRunsOn {
  if (level === "conversation") return "conversation";
  if (level === "batch") return "window";
  return kind === "custom" ? "trace_microbatch" : "arriving_trace";
}

function matchConditions(
  conditions: readonly LangWatchQLCondition[],
  runsOn: (kind: MonitorConditionKind) => MonitorConditionRunsOn,
): MonitorMatchCondition[] {
  return conditions.map(({ text, expression }) => {
    const recognised = recogniseMonitorCondition(expression);
    return {
      text,
      kind: recognised.kind,
      reads: [...recognised.reads],
      runsOn: runsOn(recognised.kind),
      dependsOn: recognised.dependsOn,
    };
  });
}

const MODES: Readonly<Record<MonitorQueryLevel, MonitorMatchPlan["mode"]>> = {
  trace: "streaming",
  conversation: "conversation_end",
  batch: "scheduled",
};

/**
 * Which conditions run on the arriving trace and which need the conversation or the window. A
 * custom condition at trace level moves the plan to a one-minute micro-batch.
 */
export function deriveMonitorMatchPlan(input: {
  level: MonitorQueryLevel;
  conditions: readonly LangWatchQLCondition[];
  selections: readonly LangWatchQLSelection[];
  endRule: MonitorEndRule | null;
  endConditions: readonly LangWatchQLCondition[];
}): MonitorMatchPlan {
  const { level, endRule } = input;
  const conditions = matchConditions(input.conditions, (kind) => runsOnFor(level, kind));
  const endConditions = matchConditions(input.endConditions, (kind) => runsOnFor("trace", kind));
  const every = [...conditions, ...endConditions];
  const microbatch = conditions.some((condition) => condition.runsOn === "trace_microbatch");
  return {
    version: 1,
    mode: level === "trace" && microbatch ? "microbatch" : MODES[level],
    conditions,
    end:
      level === "conversation" && endRule
        ? {
            onEndedAttribute: endRule.onEndedAttribute,
            quietMinutes: endRule.quietMinutes,
            conditions: endConditions,
          }
        : null,
    reads: [...new Set(every.flatMap((condition) => condition.reads))],
    dependsOn: [
      ...new Set(every.flatMap((condition) => (condition.dependsOn ? [condition.dependsOn] : []))),
    ],
    variables: input.selections.flatMap((selection) =>
      selection.alias === null
        ? []
        : [{ name: selection.alias, appFunction: selection.appFunction, text: selection.text }],
    ),
  };
}
