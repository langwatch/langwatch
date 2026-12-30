/**
 * The filter vocabulary of an online evaluation's query, recognised from the conditions
 * `AnalyticsApi.describeLangWatchQLStatement` returns, and the match plan derived from them.
 * Pure: the browser editor and the process share it. ADR-235.
 */
import type {
  LangWatchQLCondition,
  LangWatchQLExpression,
  LangWatchQLLiteral,
  LangWatchQLSelection,
} from "@langwatch/analytics-contract";
import { APPLICATION_ORIGINS, TRACE_ORIGIN_ATTRIBUTE } from "@langwatch/evaluator-contract";

import {
  MONITOR_MATCH_PLAN_VERSION,
  type MonitorConditionKind,
  type MonitorConditionRunsOn,
  type MonitorEndRule,
  type MonitorMatchCondition,
  type MonitorMatchPlan,
  type MonitorMatchRead,
  type MonitorQueryLevel,
  type MonitorVariableSource,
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

/** `TraceId IN (SELECT TraceId FROM <view> WHERE ...)`, or NOT IN, narrowed by a LIMIT or not. */
function anyTraceIdSubquery(expression: LangWatchQLExpression, view: string) {
  const call = callOf(expression, new Set(["in", "notIn"]));
  const [operand, subquery] = call?.arguments ?? [];
  if (!isColumn(operand, new Set(["TraceId"])) || subquery?.kind !== "subquery") return undefined;
  if (subquery.view !== view || subquery.columns.join(",") !== "TraceId") return undefined;
  return subquery;
}

/** The same subquery for the in-memory paths: a LIMIT or HAVING has no filter-language form. */
function traceIdSubquery(expression: LangWatchQLExpression, view: string) {
  const subquery = anyTraceIdSubquery(expression, view);
  return subquery?.narrowed === true ? undefined : subquery;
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

/** An evaluation subquery naming the evaluator it reads, or custom; a LIMIT still waits for it. */
function recogniseEvaluation(expression: LangWatchQLExpression): MonitorRecognisedCondition {
  const subquery = anyTraceIdSubquery(expression, "evaluations");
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

/** The statuses a reported evaluation result carries, so the only ones a run after it can see. */
const REPORTED_STATUSES: ReadonlySet<string> = new Set(["processed", "error", "skipped"]);

/** `Status = '<reported>'` or `Status IN ('<reported>', ...)`. */
function isReportedStatus(expression: LangWatchQLExpression): boolean {
  const call = callOf(expression, new Set(["equals", "in"]));
  const [operand, value] = call?.arguments ?? [];
  if (!isColumn(operand, new Set(["Status"])) || value?.kind !== "literal") return false;
  const statuses = Array.isArray(value.value) ? value.value : [value.value];
  return (
    statuses.length > 0 &&
    statuses.every((status) => typeof status === "string" && REPORTED_STATUSES.has(status))
  );
}

/**
 * The evaluation a condition waits for, none or one, so the query runs when its result lands
 * (ADR-254): a positive `TraceId IN` on its results, reading only statuses a result is reported
 * with. A NOT IN, or any other read of another evaluation, stays an ordinary condition.
 */
function conditionRunsAfter(expression: LangWatchQLExpression): string[] {
  if (!callOf(expression, new Set(["in"]))) return [];
  const { dependsOn } = recogniseEvaluation(expression);
  const subquery = anyTraceIdSubquery(expression, "evaluations");
  if (dependsOn === null || !subquery) return [];
  const readsOnlyReported = subquery.conditions.every(
    ({ expression: inner }) =>
      !comparesToLiteral(inner, (operand) => isColumn(operand, new Set(["Status"]))) ||
      isReportedStatus(inner),
  );
  return readsOnlyReported ? [dependsOn] : [];
}

/** A window bound: a trace's time, or over the conversations view a conversation's last trace. */
function isPeriodBound(expression: LangWatchQLExpression): boolean {
  const call = callOf(expression, COMPARISONS);
  const [column, parameter] = call?.arguments ?? [];
  return (
    isColumn(column, new Set(["OccurredAt", "LastTraceAt"])) &&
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

/**
 * A condition the trace filter language cannot say exactly waits for the micro-batch, and so
 * does one on another monitor's result: that run is usually not done when the trace settles.
 */
function runsOnFor(input: {
  level: MonitorQueryLevel;
  kind: MonitorConditionKind;
  filter: string | null;
}): MonitorConditionRunsOn {
  if (input.level === "conversation") return "conversation";
  if (input.level === "batch") return "window";
  if (input.filter === null || input.kind === "evaluation") return "trace_microbatch";
  return "arriving_trace";
}

function matchConditions(
  conditions: readonly LangWatchQLCondition[],
  level: MonitorQueryLevel,
): MonitorMatchCondition[] {
  return conditions.map(({ text, expression }) => {
    const recognised = recogniseMonitorCondition(expression);
    const filter =
      recognised.kind === "custom" ? null : (translateMonitorCondition(expression) ?? null);
    return {
      text,
      kind: recognised.kind,
      reads: [...recognised.reads],
      runsOn: runsOnFor({ level, kind: recognised.kind, filter }),
      dependsOn: recognised.dependsOn,
      filter,
    };
  });
}

/** Mirrors the trace filter language's own cap, `MAX_FILTER_NODE_COUNT` in the trace contract. */
export const MONITOR_FILTER_NODE_LIMIT = 20;

/** The arriving-trace filters of a plan ANDed; each is a tag, a NOT or a parenthesised group. */
export function joinMonitorConditionFilters(filters: readonly string[]): string {
  return filters.filter((filter) => filter !== "").join(" AND ");
}

/**
 * The nodes the trace filter language parses a translated filter into: one per tag (one colon
 * each, field names never hold one), per parenthesis, and per AND, OR or NOT standing alone.
 */
export function countMonitorFilterNodes(filter: string): number {
  const unquoted = filter.replace(/"(?:[^"\\]|\\.)*("?)/g, (text, close) => (close ? '""' : text));
  const tags = (unquoted.match(/:/g) ?? []).length;
  const groups = (unquoted.match(/\(/g) ?? []).length;
  const operators = (unquoted.match(/(?:^|[\s(])(?:AND|OR|NOT)(?=[\s(])/g) ?? []).length;
  return tags + groups + operators;
}

/** Whether a trace-level plan can run on the arriving trace, as one filter within the cap. */
function streams(
  conditions: readonly MonitorMatchCondition[],
  variables: readonly { source: MonitorVariableSource | null }[],
): boolean {
  if (conditions.some((condition) => condition.runsOn !== "arriving_trace")) return false;
  if (variables.some((variable) => variable.source === null)) return false;
  const filters = conditions.map((condition) => condition.filter ?? "");
  return countMonitorFilterNodes(joinMonitorConditionFilters(filters)) <= MONITOR_FILTER_NODE_LIMIT;
}

const MODES: Readonly<Record<MonitorQueryLevel, MonitorMatchPlan["mode"]>> = {
  trace: "streaming",
  conversation: "conversation_end",
  batch: "scheduled",
};

/** The evaluations a trace-level query's conditions wait for, each once. */
function runsAfterOf(conditions: readonly LangWatchQLCondition[]): string[] {
  return [...new Set(conditions.flatMap(({ expression }) => conditionRunsAfter(expression)))];
}

/**
 * Which conditions run on the arriving trace and which need the conversation or the window. At
 * trace level, anything `streams` refuses moves the plan to a one-minute micro-batch (ADR-239).
 */
export function deriveMonitorMatchPlan(input: {
  level: MonitorQueryLevel;
  conditions: readonly LangWatchQLCondition[];
  selections: readonly LangWatchQLSelection[];
  endRule: MonitorEndRule | null;
  endConditions: readonly LangWatchQLCondition[];
}): MonitorMatchPlan {
  const { level, endRule } = input;
  const conditions = matchConditions(input.conditions, level);
  const endConditions = matchConditions(input.endConditions, "trace");
  const every = [...conditions, ...endConditions];
  const variables = input.selections.flatMap((selection) =>
    selection.alias === null
      ? []
      : [
          {
            name: selection.alias,
            appFunction: selection.appFunction,
            text: selection.text,
            source: deriveMonitorVariableSource(selection) ?? null,
          },
        ],
  );
  return {
    version: MONITOR_MATCH_PLAN_VERSION,
    mode: level === "trace" && !streams(conditions, variables) ? "microbatch" : MODES[level],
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
    runsAfter: level === "trace" ? runsAfterOf(input.conditions) : [],
    variables,
  };
}

/** Trace columns the filter language compares as numbers, by their filter field. */
const NUMERIC_FILTER_FIELDS: ReadonlyMap<string, string> = new Map([
  ["TotalCost", "cost"],
  ["TotalDurationMs", "duration"],
  ["SpanCount", "spans"],
  ["TotalPromptTokenCount", "promptTokens"],
  ["TotalCompletionTokenCount", "completionTokens"],
]);

/** Trace columns the filter language compares as text, by their filter field. */
const TEXT_FILTER_FIELDS: ReadonlyMap<string, string> = new Map([
  ["TraceName", "traceName"],
  ["TopicId", "topic"],
  ["SubTopicId", "subtopic"],
  ["SelectedPromptId", "selectedPrompt"],
  ["LastUsedPromptId", "lastUsedPrompt"],
]);

const NUMERIC_OPERATORS: ReadonlyMap<string, string> = new Map([
  ["equals", ":"],
  ["less", ":<"],
  ["greater", ":>"],
  ["lessOrEquals", ":<="],
  ["greaterOrEquals", ":>="],
]);

/** A filter field name the language reads as one token. */
const SAFE_FIELD = /^[A-Za-z0-9_.-]+$/;

type FilterValue = (literal: LangWatchQLLiteral) => string | undefined;

/** Always quoted, so a value such as `007` stays text. */
const quotedValue: FilterValue = (value) =>
  typeof value === "string" ? `"${value.replace(/[\\"]/g, "\\$&")}"` : undefined;

/** A plain non-negative decimal, the only number form the filter language reads back exactly. */
const numberValue: FilterValue = (value) => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  const text = String(value);
  return /^\d+(\.\d+)?$/.test(text) ? text : undefined;
};

function translateAlternatives(filters: readonly (string | undefined)[]): string | undefined {
  if (filters.length === 0 || filters.some((filter) => filter === undefined)) return undefined;
  return filters.length === 1 ? filters[0] : `(${filters.join(" OR ")})`;
}

function translateNegation(filter: string | undefined): string | undefined {
  return filter === undefined ? undefined : `NOT (${filter})`;
}

/**
 * `<column> <op> <literal>` as `field<op>value`. Text compares by equality only; `!=` and
 * NOT IN negate the whole condition, which keeps a missing value out on both sides.
 */
function translateComparison(input: {
  expression: LangWatchQLExpression;
  field: string;
  value: FilterValue;
  numeric: boolean;
}): string | undefined {
  const { expression, field, value } = input;
  if (expression.kind !== "call" || !SAFE_FIELD.test(field)) return undefined;
  const operand = expression.arguments[1];
  if (operand?.kind !== "literal") return undefined;
  const single = (operator: string, literal: LangWatchQLLiteral) => {
    const text = value(literal);
    return text === undefined ? undefined : `${field}${operator}${text}`;
  };
  const members = Array.isArray(operand.value) ? operand.value : undefined;
  const list = () =>
    members ? translateAlternatives(members.map((member) => single(":", member))) : undefined;
  if (expression.name === "equals") return single(":", operand.value);
  if (expression.name === "notEquals") return translateNegation(single(":", operand.value));
  if (expression.name === "in") return list();
  if (expression.name === "notIn") return translateNegation(list());
  const operator = input.numeric ? NUMERIC_OPERATORS.get(expression.name) : undefined;
  return operator === undefined ? undefined : single(operator, operand.value);
}

/** The column a comparison reads: its first argument. */
function pickComparedOperand(expression: LangWatchQLExpression): LangWatchQLExpression | undefined {
  return expression.kind === "call" ? expression.arguments[0] : undefined;
}

/** The literal a comparison or a call compares against: its second argument. */
function pickComparedLiteral(expression: LangWatchQLExpression): LangWatchQLLiteral | undefined {
  const value = expression.kind === "call" ? expression.arguments[1] : undefined;
  return value?.kind === "literal" ? value.value : undefined;
}

/** Whether a comparison keeps exactly the origins that count as the application. */
function keepsApplicationOrigins(expression: LangWatchQLExpression): boolean {
  if (expression.kind !== "call" || expression.name !== "in") return false;
  const origins = [pickComparedLiteral(expression)].flat();
  return (
    origins.length === APPLICATION_ORIGINS.length &&
    APPLICATION_ORIGINS.every((origin) => origins.includes(origin))
  );
}

/**
 * `Attributes['k'] = 'v'` as `trace.attribute.k:"v"`, by text equality. The application's
 * traffic is `origin:"application"`, which reads a missing origin as application too.
 */
function translateAttribute(expression: LangWatchQLExpression): string | undefined {
  const access = pickComparedOperand(expression);
  const key = access === undefined ? undefined : pickComparedLiteral(access);
  if (typeof key !== "string") return undefined;
  if (key === TRACE_ORIGIN_ATTRIBUTE && keepsApplicationOrigins(expression)) {
    return 'origin:"application"';
  }
  return translateComparison({
    expression,
    field: `trace.attribute.${key}`,
    value: quotedValue,
    numeric: false,
  });
}

function translateTraceField(expression: LangWatchQLExpression): string | undefined {
  const operand = pickComparedOperand(expression);
  const name = operand?.kind === "column" ? operand.name : "";
  const numeric = NUMERIC_FILTER_FIELDS.get(name);
  if (numeric) {
    return translateComparison({ expression, field: numeric, value: numberValue, numeric: true });
  }
  const text = TEXT_FILTER_FIELDS.get(name);
  if (!text) return undefined;
  return translateComparison({ expression, field: text, value: quotedValue, numeric: false });
}

/** `has(Models, 'x')` as `model:"x"`; a `*` would read as a wildcard there. */
function translateModel(expression: LangWatchQLExpression): string | undefined {
  const model = pickComparedLiteral(expression);
  if (typeof model !== "string" || model.includes("*")) return undefined;
  return `model:${quotedValue(model)}`;
}

/** The subquery's translateMembership, or NOT for `TraceId NOT IN (...)`. */
function translateMembership(
  expression: LangWatchQLExpression,
  filter: string | undefined,
): string | undefined {
  return expression.kind === "call" && expression.name === "notIn"
    ? translateNegation(filter)
    : filter;
}

/**
 * One span name: `spanName:"x"`. Two conditions on a span would each hold on any span in the
 * filter language, not on the same one, so they wait for the micro-batch.
 */
function translateSpan(expression: LangWatchQLExpression): string | undefined {
  const subquery = traceIdSubquery(expression, "spans");
  const [only, ...more] = subquery?.conditions ?? [];
  if (!only || more.length > 0) return undefined;
  const operand = pickComparedOperand(only.expression);
  if (operand?.kind !== "column" || operand.name !== "SpanName") return undefined;
  const name = only.expression.kind === "call" ? only.expression.name : "";
  if (name !== "equals" && name !== "in") return undefined;
  const filter = translateComparison({
    expression: only.expression,
    field: "spanName",
    value: quotedValue,
    numeric: false,
  });
  return translateMembership(expression, filter);
}

const VERDICTS: ReadonlyMap<LangWatchQLLiteral, string> = new Map<LangWatchQLLiteral, string>([
  [true, "pass"],
  [1, "pass"],
  [false, "fail"],
  [0, "fail"],
]);

const RESULT_TEXT_FIELDS: ReadonlyMap<string, string> = new Map([
  ["Label", "evaluatorLabel"],
  ["Status", "evaluatorStatus"],
]);

/** `Passed = 1` or `= 0` as the verdict; any other comparison has no exact verdict filter. */
function translateVerdict(input: {
  name: string;
  literal: LangWatchQLLiteral | undefined;
}): string | undefined {
  if (input.name !== "equals" || input.literal === undefined) return undefined;
  const verdict = VERDICTS.get(input.literal);
  return verdict ? `evaluatorVerdict:${verdict}` : undefined;
}

/**
 * One result condition inside an evaluation subquery, bound to that evaluator's runs. A label
 * or status IN list repeats the field, which a bound group reads as alternatives; a score list
 * would not stay bound to the evaluator, so it waits for the micro-batch.
 */
function translateEvaluationResult(expression: LangWatchQLExpression): string | undefined {
  const operand = pickComparedOperand(expression);
  const column = operand?.kind === "column" ? operand.name : "";
  const name = expression.kind === "call" ? expression.name : "";
  if (column === "Score") {
    if (name === "notEquals" || name === "in" || name === "notIn") return undefined;
    return translateComparison({
      expression,
      field: "evaluatorScore",
      value: numberValue,
      numeric: true,
    });
  }
  const literal = pickComparedLiteral(expression);
  if (column === "Passed") return translateVerdict({ name, literal });
  const field = RESULT_TEXT_FIELDS.get(column);
  if (!field || (name !== "equals" && name !== "in") || literal === undefined) return undefined;
  const values = [literal].flat().map((value) => quotedValue(value));
  if (values.length === 0 || values.some((value) => value === undefined)) return undefined;
  return values.map((value) => `${field}:${value}`).join(" AND ");
}

/**
 * `(evaluator:"x" AND <result conditions>)`: one group, so its conditions hold on x's runs. A
 * group reads a repeated field as alternatives, so two conditions on one column wait for the
 * micro-batch rather than loosen into an OR.
 */
function translateEvaluation(expression: LangWatchQLExpression): string | undefined {
  const subquery = traceIdSubquery(expression, "evaluations");
  if (!subquery) return undefined;
  const group = translateEvaluationGroup(subquery.conditions.map((c) => c.expression));
  if (group === undefined) return undefined;
  return translateMembership(expression, `(${group.join(" AND ")})`);
}

const columnOf = (expression: LangWatchQLExpression): string => {
  const operand = pickComparedOperand(expression);
  return operand?.kind === "column" ? operand.name : "";
};

/** The terms of one evaluation group, evaluator first; undefined when one cannot be said. */
function translateEvaluationGroup(conditions: LangWatchQLExpression[]): string[] | undefined {
  const columns = conditions.map(columnOf);
  if (new Set(columns).size !== columns.length) return undefined;
  const evaluatorCondition = conditions.find((_, index) => columns[index] === "EvaluatorId");
  const evaluatorValue = evaluatorCondition && pickComparedLiteral(evaluatorCondition);
  const evaluator = evaluatorValue === undefined ? undefined : quotedValue(evaluatorValue);
  if (evaluator === undefined) return undefined;
  const parts = conditions
    .filter((_, index) => columns[index] !== "EvaluatorId")
    .map(translateEvaluationResult);
  if (parts.some((part) => part === undefined)) return undefined;
  return [`evaluator:${evaluator}`, ...parts.filter((part) => part !== undefined)];
}

/**
 * A vocabulary condition in the trace filter language, for the arriving trace: empty when it
 * always holds there (a batch window bound), undefined when the language cannot say it exactly
 * (text search on the captured input or output, span content, several span conditions).
 */
export function translateMonitorCondition(expression: LangWatchQLExpression): string | undefined {
  switch (recogniseMonitorCondition(expression).kind) {
    case "period":
      return "";
    case "attribute":
      return translateAttribute(expression);
    case "trace_field":
      return translateTraceField(expression);
    case "model":
      return translateModel(expression);
    case "span":
      return translateSpan(expression);
    case "evaluation":
      return translateEvaluation(expression);
    default:
      return undefined;
  }
}

const COLUMN_SOURCES: ReadonlyMap<string, MonitorVariableSource> = new Map([
  ["CapturedInput", "trace_input"],
  ["CapturedOutput", "trace_output"],
  ["TraceId", "trace_id"],
  ["ConversationId", "conversation_id"],
]);

/**
 * `llm_readable_trace(TraceId)`, or with a whole-number literal budget the arriving trace
 * renders under (ADR-239). Any other budget, a column or an expression, needs the ClickHouse
 * render.
 */
const ARRIVING_DIGEST = /^llm_readable_trace\(\s*TraceId\s*(?:,\s*([1-9]\d{0,8})\s*)?\)$/i;

function selectionExpression(selection: Pick<LangWatchQLSelection, "text">): string {
  return selection.text
    .trimEnd()
    .replace(/\sAS\s+[`"]?\w+[`"]?$/i, "")
    .trim();
}

/** Where the arriving trace already has a selection's value; undefined if only ClickHouse does. */
export function deriveMonitorVariableSource(
  selection: Pick<LangWatchQLSelection, "text" | "appFunction">,
): MonitorVariableSource | undefined {
  const expression = selectionExpression(selection);
  if (selection.appFunction === "llm_readable_trace") {
    return ARRIVING_DIGEST.test(expression) ? "trace_digest" : undefined;
  }
  if (selection.appFunction !== null) return undefined;
  return COLUMN_SOURCES.get(expression);
}

/**
 * The literal token budget of an LLM-readable trace the arriving trace renders; else undefined.
 * Read from the selection's text at run time, so a stored plan never carries it.
 */
export function deriveMonitorVariableBudget(
  selection: Pick<LangWatchQLSelection, "text" | "appFunction">,
): number | undefined {
  if (selection.appFunction !== "llm_readable_trace") return undefined;
  const budget = ARRIVING_DIGEST.exec(selectionExpression(selection))?.[1];
  return budget === undefined ? undefined : Number(budget);
}
