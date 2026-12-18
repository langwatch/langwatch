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
import type { Named } from "@langwatch/module";
import {
  countMonitorFilterNodes,
  joinMonitorConditionFilters,
  MONITOR_FILTER_NODE_LIMIT,
  MONITOR_PERIOD_PARAMETERS,
  recogniseMonitorCondition,
  translateMonitorCondition,
} from "@langwatch/monitor-contract";
import { z } from "zod";

import type { TriggerKind } from "./trigger.ts";

export const TRIGGER_MATCH_PLAN_VERSION = 1 as const;

/** The views a trigger statement may read. */
export const TRIGGER_QUERY_SUBJECTS = ["traces", "evaluations"] as const;
export const triggerQuerySubjectSchema = z.enum(TRIGGER_QUERY_SUBJECTS);
export type TriggerQuerySubject = z.infer<typeof triggerQuerySubjectSchema>;

/** Rows fire once per row; a value fires when it crosses a line. */
export const TRIGGER_QUERY_SHAPES = ["rows", "value"] as const;
export const triggerQueryShapeSchema = z.enum(TRIGGER_QUERY_SHAPES);
export type TriggerQueryShape = z.infer<typeof triggerQueryShapeSchema>;

/**
 * Where a condition is checked: on the settled trace in memory, on the evaluation event itself,
 * by a ClickHouse pass over queued ids (the micro-batch), or as the value statement's window.
 */
export const TRIGGER_CONDITION_RUNS_ON = [
  "settled_trace",
  "evaluation_event",
  "microbatch",
  "window",
] as const;
export const triggerConditionRunsOnSchema = z.enum(TRIGGER_CONDITION_RUNS_ON);
export type TriggerConditionRunsOn = z.infer<typeof triggerConditionRunsOnSchema>;

/** Evaluation columns a condition on the evaluation event may compare against a literal. */
export const TRIGGER_EVALUATION_ROW_COLUMNS = [
  "EvaluatorId",
  "EvaluatorName",
  "EvaluatorType",
  "EvaluatorVersion",
  "Status",
  "Passed",
  "Score",
  "Label",
  "Reason",
  "Origin",
  "IsGuardrail",
  "CostUsd",
  "ConversationId",
] as const;
export const triggerEvaluationRowColumnSchema = z.enum(TRIGGER_EVALUATION_ROW_COLUMNS);
export type TriggerEvaluationRowColumn = z.infer<typeof triggerEvaluationRowColumnSchema>;

export const TRIGGER_ROW_OPERATORS = [
  "equals",
  "notEquals",
  "less",
  "greater",
  "lessOrEquals",
  "greaterOrEquals",
  "in",
  "notIn",
] as const;
export const triggerRowOperatorSchema = z.enum(TRIGGER_ROW_OPERATORS);
export type TriggerRowOperator = z.infer<typeof triggerRowOperatorSchema>;

const literalSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

/** `column <operator> value` on the evaluation event; a list for `in` and `notIn`. */
const triggerEvaluationRowConditionSchemaDefinition = z
  .object({
    column: triggerEvaluationRowColumnSchema,
    operator: triggerRowOperatorSchema,
    value: z.union([literalSchema, z.array(literalSchema)]),
  })
  .strict();
export interface TriggerEvaluationRowConditionSchema extends Named<
  typeof triggerEvaluationRowConditionSchemaDefinition
> {}
export const triggerEvaluationRowConditionSchema: TriggerEvaluationRowConditionSchema =
  triggerEvaluationRowConditionSchemaDefinition;
export type TriggerEvaluationRowCondition = z.infer<typeof triggerEvaluationRowConditionSchema>;

/**
 * Added by the compiler to every evaluations statement and never removable: only online results
 * and guardrail results fire, so backfill and audit results never do.
 */
export const TRIGGER_EVALUATION_ORIGIN_GUARD = "(Origin = 'online' OR IsGuardrail = 1)";

const triggerMatchConditionSchemaDefinition = z
  .object({
    text: z.string(),
    kind: z.string(),
    runsOn: triggerConditionRunsOnSchema,
    /** The condition in the trace filter language; null when it is not checked on the trace. */
    filter: z.string().nullable(),
    /** The condition on the evaluation event; null when it is not checked there. */
    evaluationRow: z.array(triggerEvaluationRowConditionSchema).nullable(),
    /** True for a condition the compiler added, which the author cannot remove. */
    added: z.boolean(),
  })
  .strict();
export type TriggerMatchCondition = z.infer<typeof triggerMatchConditionSchemaDefinition>;

/** The column a value statement fires on, and the one that counts the results it is made of. */
export const TRIGGER_VALUE_COLUMN = "value";
export const TRIGGER_VALUE_COUNT_COLUMN = "n";

/** What a value statement returns: one value, or one per group of its GROUP BY. */
const triggerValueOutputSchemaDefinition = z
  .object({
    /** The result columns whose values name one group; empty for one value over everything. */
    groupBy: z.array(z.string()),
    /** Whether the statement returns `n`, so a value made of too few results never fires. */
    counts: z.boolean(),
  })
  .strict();
export interface TriggerValueOutputSchema extends Named<
  typeof triggerValueOutputSchemaDefinition
> {}
export const triggerValueOutputSchema: TriggerValueOutputSchema =
  triggerValueOutputSchemaDefinition;
export type TriggerValueOutput = z.infer<typeof triggerValueOutputSchema>;

const triggerMatchPlanSchemaDefinition = z
  .object({
    version: z.literal(TRIGGER_MATCH_PLAN_VERSION),
    subject: triggerQuerySubjectSchema,
    shape: triggerQueryShapeSchema,
    conditions: z.array(triggerMatchConditionSchemaDefinition),
    /** Every settled-trace condition ANDed, in the trace filter language; null when none. */
    traceFilter: z.string().nullable(),
    /** Every evaluation-event condition, the origin guard included; empty on `traces`. */
    evaluationRow: z.array(triggerEvaluationRowConditionSchema),
    /** Whether a condition can only be checked in ClickHouse. */
    needsClickHouse: z.boolean(),
    /** Whether the statement binds the dashboard period parameters as its window. */
    usesPeriod: z.boolean(),
    /** A value statement's output; null or absent for rows. */
    value: triggerValueOutputSchema.nullable().optional(),
  })
  .strict();
export interface TriggerMatchPlanSchema extends Named<typeof triggerMatchPlanSchemaDefinition> {}
export const triggerMatchPlanSchema: TriggerMatchPlanSchema = triggerMatchPlanSchemaDefinition;
export type TriggerMatchPlan = z.infer<typeof triggerMatchPlanSchema>;

/** The statement as stored: one LangWatchQL SELECT with no LIMIT. */
export const triggerQueryStatementSchema = z.string().trim().min(1).max(20_000);

/** Why a described statement cannot be a trigger. */
export type TriggerQueryRefusal =
  | Readonly<{ reason: "view"; view: string }>
  | Readonly<{ reason: "shape" }>
  | Readonly<{ reason: "limit" }>
  | Readonly<{ reason: "window" }>
  | Readonly<{ reason: "group" }>;

export type TriggerMatchPlanResult =
  | Readonly<{ ok: true; plan: TriggerMatchPlan }>
  | Readonly<{ ok: false; refusal: TriggerQueryRefusal }>;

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

/** The name a selection's column carries in the result: its alias, else its text. */
function outputName(selection: Pick<LangWatchQLSelection, "text" | "alias">): string {
  return selection.alias ?? selection.text.trim();
}

/**
 * A value statement's group columns: every GROUP BY expression must be selected, by its alias or
 * its text, so each group is told apart in the result. GROUP BY ALL groups by every other column.
 */
function deriveValueOutput(input: {
  selections: readonly LangWatchQLSelection[];
  groupBy: readonly string[];
}): TriggerValueOutput | undefined {
  const reserved: ReadonlySet<string> = new Set([TRIGGER_VALUE_COLUMN, TRIGGER_VALUE_COUNT_COLUMN]);
  const others = input.selections.filter((selection) => !reserved.has(outputName(selection)));
  const counts = input.selections.some((s) => outputName(s) === TRIGGER_VALUE_COUNT_COLUMN);
  const normalise = (text: string) => text.replace(/\s+/g, "").toLowerCase();
  if (input.groupBy.length === 1 && input.groupBy[0]?.toUpperCase() === "ALL") {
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
}): TriggerMatchPlanResult {
  const subject = triggerQuerySubjectSchema.safeParse(input.view);
  if (!subject.success) return { ok: false, refusal: { reason: "view", view: input.view } };
  if (input.hasLimit) return { ok: false, refusal: { reason: "limit" } };
  const shape = classifyShape({ subject: subject.data, selections: input.selections });
  if (!shape) return { ok: false, refusal: { reason: "shape" } };
  const written = input.conditions.map(
    subject.data === "traces" ? traceCondition : evaluationCondition,
  );
  const conditions = subject.data === "evaluations" ? [...written, ORIGIN_GUARD] : written;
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
