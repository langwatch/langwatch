/**
 * A trigger's LangWatchQL statement and its match plan: what it is about (traces or evaluation
 * results), what it returns (rows or one value) and where each condition is checked. Pure, shared
 * by the save and the runtime. Spec: specs/trigger-query.feature.
 */
import type {
  LangWatchQLCondition,
  LangWatchQLExpression,
  LangWatchQLLiteral,
  LangWatchQLSelection,
} from "@langwatch/analytics-contract";
import {
  countMonitorFilterNodes,
  joinMonitorConditionFilters,
  MONITOR_FILTER_NODE_LIMIT,
  MONITOR_PERIOD_PARAMETERS,
  recogniseMonitorCondition,
  translateMonitorCondition,
} from "@langwatch/monitor-contract";

import {
  TRIGGER_EVALUATION_ORIGIN_GUARD,
  TRIGGER_EVALUATION_ROW_COLUMNS,
  TRIGGER_MATCH_PLAN_VERSION,
  TRIGGER_ROW_OPERATORS,
  TRIGGER_VALUE_COLUMN,
  TRIGGER_VALUE_COUNT_COLUMN,
  type TriggerEvaluationRowCondition,
  type TriggerMatchCondition,
  type TriggerMatchPlan,
  type TriggerMatchPlanResult,
  type TriggerQueryShape,
  type TriggerQuerySubject,
  type TriggerValueOutput,
  triggerEvaluationRowColumnSchema,
  triggerQuerySubjectSchema,
  triggerRowOperatorSchema,
} from "./trigger-match-plan.ts";
import type { TriggerKind } from "./trigger.ts";

/** ALERT for a value, AUTOMATION for rows; REPORT is never derived from a statement. */
export function triggerKindForShape(
  shape: TriggerQueryShape,
): Extract<TriggerKind, "AUTOMATION" | "ALERT"> {
  return shape === "value" ? "ALERT" : "AUTOMATION";
}

const COMPARISONS: ReadonlySet<string> = new Set(TRIGGER_ROW_OPERATORS);
const ROW_COLUMNS: ReadonlySet<string> = new Set(TRIGGER_EVALUATION_ROW_COLUMNS);

function selectionExpression(selection: Pick<LangWatchQLSelection, "text">): string {
  return selection.text.replace(/\s+AS\s+[`"]?\w+[`"]?\s*$/i, "").trim();
}

/** A selection aliased `value` makes a value statement; a bare id column makes rows. */
function classifyShape(input: {
  subject: TriggerQuerySubject;
  selections: readonly LangWatchQLSelection[];
}): TriggerQueryShape | undefined {
  if (input.selections.some((selection) => selection.alias === TRIGGER_VALUE_COLUMN)) {
    return "value";
  }
  const ids = input.subject === "evaluations" ? ["TraceId", "EvaluationId"] : ["TraceId"];
  const selectsId = input.selections.some((selection) =>
    ids.includes(selectionExpression(selection)),
  );
  return selectsId ? "rows" : undefined;
}

function isPeriodBound(expression: LangWatchQLExpression): boolean {
  if (expression.kind !== "call" || !COMPARISONS.has(expression.name)) return false;
  const [column, parameter] = expression.arguments;
  return (
    column?.kind === "column" &&
    parameter?.kind === "parameter" &&
    MONITOR_PERIOD_PARAMETERS.includes(parameter.name)
  );
}

function isScalar(value: LangWatchQLLiteral): value is string | number | boolean | null {
  return !Array.isArray(value);
}

/** `<evaluation column> <op> <literal>`, as it is checked on the evaluation event. */
function parseEvaluationRowCondition(
  expression: LangWatchQLExpression,
): TriggerEvaluationRowCondition | undefined {
  if (expression.kind !== "call" || !COMPARISONS.has(expression.name)) return undefined;
  const [column, value] = expression.arguments;
  if (column?.kind !== "column" || !ROW_COLUMNS.has(column.name)) return undefined;
  if (value?.kind !== "literal") return undefined;
  const operator = triggerRowOperatorSchema.parse(expression.name);
  const listed = operator === "in" || operator === "notIn";
  if (listed !== Array.isArray(value.value)) return undefined;
  const literal = value.value;
  if (Array.isArray(literal)) {
    if (!literal.every(isScalar)) return undefined;
    return {
      column: triggerEvaluationRowColumnSchema.parse(column.name),
      operator,
      value: literal,
    };
  }
  return { column: triggerEvaluationRowColumnSchema.parse(column.name), operator, value: literal };
}

/** `TraceId [NOT] IN (SELECT TraceId FROM traces WHERE ...)` as one trace filter, or undefined. */
function translateTraceSubquery(expression: LangWatchQLExpression): string | undefined {
  if (expression.kind !== "call" || (expression.name !== "in" && expression.name !== "notIn")) {
    return undefined;
  }
  const [operand, subquery] = expression.arguments;
  if (operand?.kind !== "column" || operand.name !== "TraceId") return undefined;
  if (subquery?.kind !== "subquery" || subquery.view !== "traces") return undefined;
  if (subquery.narrowed === true) return undefined;
  if (subquery.columns.join(",") !== "TraceId" || subquery.conditions.length === 0)
    return undefined;
  const filters = subquery.conditions.map(({ expression: inner }) =>
    recogniseMonitorCondition(inner).kind === "custom"
      ? undefined
      : translateMonitorCondition(inner),
  );
  if (filters.some((filter) => filter === undefined)) return undefined;
  const joined = joinMonitorConditionFilters(filters.filter((filter) => filter !== undefined));
  if (joined === "") return undefined;
  return expression.name === "notIn" ? `NOT (${joined})` : `(${joined})`;
}

function traceConditionRunsOn(input: {
  kind: TriggerMatchCondition["kind"];
  filter: string | undefined;
}): TriggerMatchCondition["runsOn"] {
  if (input.kind === "period") return "window";
  return input.filter === undefined ? "microbatch" : "settled_trace";
}

function traceCondition({ text, expression }: LangWatchQLCondition): TriggerMatchCondition {
  const kind = recogniseMonitorCondition(expression).kind;
  const filter = kind === "custom" ? undefined : translateMonitorCondition(expression);
  return {
    text,
    kind,
    runsOn: traceConditionRunsOn({ kind, filter }),
    filter: filter ?? null,
    evaluationRow: null,
    added: false,
  };
}

function evaluationCondition({ text, expression }: LangWatchQLCondition): TriggerMatchCondition {
  const base = { text, evaluationRow: null, filter: null, added: false };
  if (isPeriodBound(expression)) return { ...base, kind: "period", runsOn: "window" };
  const row = parseEvaluationRowCondition(expression);
  if (row) {
    return { ...base, kind: "evaluation_row", runsOn: "evaluation_event", evaluationRow: [row] };
  }
  const filter = translateTraceSubquery(expression);
  if (filter !== undefined) return { ...base, kind: "trace", runsOn: "settled_trace", filter };
  return { ...base, kind: "custom", runsOn: "microbatch" };
}

const PERIOD_PARAMETER = /^dashboard_context_period_(?:start|end)$/;

/** Whether a period parameter appears anywhere in an expression, its subqueries included. */
function hasPeriodParameter(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(hasPeriodParameter);
  if (typeof node !== "object" || node === null) return false;
  const { kind, name } = node as { kind?: unknown; name?: unknown };
  if (kind === "parameter" && typeof name === "string") return PERIOD_PARAMETER.test(name);
  return Object.values(node).some(hasPeriodParameter);
}

/** An aggregate call, which GROUP BY ALL leaves out of the groups it forms. */
const AGGREGATE_CALL =
  /\b(?:count|sum|avg|min|max|any|anyLast|anyHeavy|argMin|argMax|uniq\w*|quantile\w*|median\w*|groupArray\w*|groupUniqArray\w*|stddev\w*|var\w*|covar\w*|corr|topK\w*|entropy|histogram)(?:If|Array|Distinct|OrNull|OrDefault|State|Merge)*\s*\(/i;

/** The name a selection's column carries in the result: its alias, else its text. */
function outputName(selection: Pick<LangWatchQLSelection, "text" | "alias">): string {
  return selection.alias ?? selection.text.trim();
}

/**
 * A value statement's group columns: every GROUP BY expression must be selected, by its alias or
 * its text, so each group is told apart in the result. GROUP BY ALL groups by every other column,
 * so one more aggregate there would change the group's key whenever its value changes.
 */
function deriveValueOutput(input: {
  selections: readonly LangWatchQLSelection[];
  groupBy: readonly string[];
}): TriggerValueOutput | undefined {
  const reserved: ReadonlySet<string> = new Set([TRIGGER_VALUE_COLUMN, TRIGGER_VALUE_COUNT_COLUMN]);
  const others = input.selections.filter((selection) => !reserved.has(outputName(selection)));
  const counts = input.selections.some((s) => outputName(s) === TRIGGER_VALUE_COUNT_COLUMN);
  const normalise = (text: string) => text.replace(/\s+/g, "").toLowerCase();
  const [first] = input.groupBy;
  const isGroupByAll = input.groupBy.length === 1 && first?.toUpperCase() === "ALL";
  if (isGroupByAll) {
    const isAggregate = (selection: LangWatchQLSelection) =>
      AGGREGATE_CALL.test(selectionExpression(selection));
    if (others.some(isAggregate)) return undefined;
    return { groupBy: others.map(outputName), counts };
  }
  const groupBy: string[] = [];
  for (const expression of input.groupBy) {
    const selected = others.find(
      (selection) =>
        selection.alias === expression.trim() ||
        normalise(selectionExpression(selection)) === normalise(expression),
    );
    if (!selected) return undefined;
    groupBy.push(outputName(selected));
  }
  return { groupBy: [...new Set(groupBy)], counts };
}

const ORIGIN_GUARD: TriggerMatchCondition = {
  text: TRIGGER_EVALUATION_ORIGIN_GUARD,
  kind: "origin_guard",
  runsOn: "evaluation_event",
  filter: null,
  evaluationRow: null,
  added: true,
};

/**
 * The plan's conditions: the WHERE, then the origin guard. A rows statement has no window and the
 * micro-batch reads only a day before its ids, so it may name no period and filter no groups.
 */
function planConditions(input: {
  subject: TriggerQuerySubject;
  shape: "rows" | "value";
  conditions: readonly LangWatchQLCondition[];
  afterWhere?: readonly string[];
}): { ok: true; conditions: TriggerMatchCondition[] } | { ok: false; reason: "period" | "having" } {
  const where = input.conditions.map(
    input.subject === "traces" ? traceCondition : evaluationCondition,
  );
  const conditions = input.subject === "evaluations" ? [...where, ORIGIN_GUARD] : where;
  if (input.shape === "value") return { ok: true, conditions };
  if ((input.afterWhere ?? []).length > 0) return { ok: false, reason: "having" };
  if (input.conditions.some(hasPeriodParameter)) return { ok: false, reason: "period" };
  return { ok: true, conditions };
}

/**
 * The plan of a described statement. A trace filter past the filter language's node cap, or any
 * condition it cannot say, needs ClickHouse; the plan says so rather than refusing.
 */
export function deriveTriggerMatchPlan(input: {
  view: string;
  conditions: readonly LangWatchQLCondition[];
  selections: readonly LangWatchQLSelection[];
  hasLimit: boolean;
  /** The GROUP BY expressions as written; `["ALL"]` for GROUP BY ALL. */
  groupBy?: readonly string[];
  /** The HAVING and QUALIFY conditions as written. */
  afterWhere?: readonly string[];
}): TriggerMatchPlanResult {
  const subject = triggerQuerySubjectSchema.safeParse(input.view);
  if (!subject.success) return { ok: false, refusal: { reason: "view", view: input.view } };
  if (input.hasLimit) return { ok: false, refusal: { reason: "limit" } };
  const shape = classifyShape({ subject: subject.data, selections: input.selections });
  if (!shape) return { ok: false, refusal: { reason: "shape" } };
  const planned = planConditions({ ...input, subject: subject.data, shape });
  if (!planned.ok) return { ok: false, refusal: { reason: planned.reason } };
  const { conditions } = planned;
  const filters = conditions.flatMap((condition) =>
    condition.runsOn === "settled_trace" && condition.filter !== null ? [condition.filter] : [],
  );
  const traceFilter = joinMonitorConditionFilters(filters);
  const overCap = countMonitorFilterNodes(traceFilter) > MONITOR_FILTER_NODE_LIMIT;
  const usesPeriod = conditions.some((condition) => condition.runsOn === "window");
  const value =
    shape === "value"
      ? deriveValueOutput({ selections: input.selections, groupBy: input.groupBy ?? [] })
      : null;
  if (value === undefined) return { ok: false, refusal: { reason: "group" } };
  if (value !== null && !usesPeriod) return { ok: false, refusal: { reason: "window" } };
  return {
    ok: true,
    plan: {
      version: TRIGGER_MATCH_PLAN_VERSION,
      subject: subject.data,
      shape,
      conditions,
      traceFilter: traceFilter === "" ? null : traceFilter,
      evaluationRow: conditions.flatMap((condition) => condition.evaluationRow ?? []),
      needsClickHouse: overCap || conditions.some((condition) => condition.runsOn === "microbatch"),
      usesPeriod,
      ...(value === null ? {} : { value }),
    },
  };
}

/** Whether the author wrote a condition that narrows the statement, the window aside. */
export function triggerPlanHasCondition(plan: TriggerMatchPlan): boolean {
  return plan.conditions.some((condition) => !condition.added && condition.runsOn !== "window");
}

/** The monitor ids an evaluations plan names with `EvaluatorId = '<id>'`. */
export function triggerPlanEvaluatorIds(plan: TriggerMatchPlan): string[] {
  return plan.evaluationRow.flatMap((condition) =>
    condition.column === "EvaluatorId" &&
    condition.operator === "equals" &&
    typeof condition.value === "string"
      ? [condition.value]
      : [],
  );
}
