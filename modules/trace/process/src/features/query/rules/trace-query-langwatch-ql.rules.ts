/**
 * The trace filter language compiled against the LangWatchQL trace view: a
 * second dialect over the same boolean structure, answering what the trace row
 * carries and naming the rest (spans, evaluations, events) as out of reach.
 * @see modules/instant-eval/specs/instant-eval-shorthand.feature
 */

import {
  EVALUATOR_FIELD,
  EVALUATOR_LABEL_FIELD,
  EVALUATOR_SCORE_FIELD,
  EVALUATOR_RUN_AT_FIELD,
  EVALUATOR_VERDICT_FIELD,
  type FieldHandler,
  FilterFieldUnknownError,
  FilterParseError,
  FilterTooComplexError,
  FilterValueRefusedError,
  type LangWatchQLTraceConditions,
  type LangWatchQLTraceFilter,
  type LangWatchQLTraceFilterValue,
  TRACE_CONVERSATION_ID_CLICKHOUSE_EXPRESSION,
  TRACE_ORIGIN_CLICKHOUSE_EXPRESSION,
  type TagToken,
  type TranslationContext,
} from "@langwatch/trace-contract";

import { TRACE_SUMMARY_TOTAL_TOKENS_FILTER_SQL } from "../../../rules/trace-token-total.rules.ts";
import type { EvaluationScope } from "./trace-query-evaluation-scope.rules.ts";
import {
  numericComparisonHandler,
  stringEqualityHandler,
  translateNumericField,
} from "./trace-query-translators.rules.ts";
import { hintForUnknownTraceFilterField } from "./trace-query-unknown-field.rules.ts";
import {
  TRACE_ATTRIBUTE_PREFIX,
  TRACE_ATTRIBUTE_PREFIX_LEGACY,
  extractStringValue,
  nextParam,
  validateAttributeKey,
  validateValueLength,
  wrap,
} from "./trace-query-values.rules.ts";
import { translateFilterAst, translateFilterConjuncts } from "./trace-query.rules.ts";

/** One field's expression over the trace view, and the facet it has to equal. */
type LangWatchQLTraceFilterField = Readonly<{
  expression: string;
  /** The name its value binds under, for a readable statement. */
  param: string;
  /** Set where the explorer's facet expression is valid over the view too. */
  facetKey?: string;
}>;

const STRING_FIELDS: Readonly<Record<string, LangWatchQLTraceFilterField>> = {
  origin: { expression: TRACE_ORIGIN_CLICKHOUSE_EXPRESSION, param: "origin", facetKey: "origin" },
  service: { expression: "Attributes['service.name']", param: "service", facetKey: "service" },
  traceName: { expression: "TraceName", param: "traceName", facetKey: "traceName" },
  traceId: { expression: "TraceId", param: "traceId" },
  user: { expression: "Attributes['langwatch.user_id']", param: "userId", facetKey: "user" },
  conversation: {
    expression: TRACE_CONVERSATION_ID_CLICKHOUSE_EXPRESSION,
    param: "conversationId",
    facetKey: "conversation",
  },
  customer: {
    expression: "Attributes['langwatch.customer_id']",
    param: "customerId",
    facetKey: "customer",
  },
  scenarioRun: {
    expression: "Attributes['scenario.run_id']",
    param: "scenarioRunId",
    facetKey: "scenarioRun",
  },
  topic: { expression: "TopicId", param: "topicId", facetKey: "topic" },
  subtopic: { expression: "SubTopicId", param: "subtopicId", facetKey: "subtopic" },
  selectedPrompt: {
    expression: "SelectedPromptId",
    param: "selectedPromptId",
    facetKey: "selectedPrompt",
  },
  lastUsedPrompt: {
    expression: "LastUsedPromptId",
    param: "lastUsedPromptId",
    facetKey: "lastUsedPrompt",
  },
  tokensEstimated: {
    expression: "if(TokensEstimated, 'estimated', 'actual')",
    param: "tokensEstimated",
    facetKey: "tokensEstimated",
  },
};

const NUMBER_FIELDS: Readonly<Record<string, LangWatchQLTraceFilterField>> = {
  cost: { expression: "TotalCost", param: "cost", facetKey: "cost" },
  duration: { expression: "TotalDurationMs", param: "duration", facetKey: "duration" },
  tokens: {
    expression: TRACE_SUMMARY_TOTAL_TOKENS_FILTER_SQL,
    param: "tokens",
    facetKey: "tokens",
  },
  promptTokens: {
    expression: "TotalPromptTokenCount",
    param: "promptTokens",
    facetKey: "promptTokens",
  },
  completionTokens: {
    expression: "TotalCompletionTokenCount",
    param: "completionTokens",
    facetKey: "completionTokens",
  },
  ttft: { expression: "TimeToFirstTokenMs", param: "ttft", facetKey: "ttft" },
  ttlt: { expression: "TimeToLastTokenMs", param: "ttlt", facetKey: "ttlt" },
  tokensPerSecond: {
    expression: "TokensPerSecond",
    param: "tokensPerSecond",
    facetKey: "tokensPerSecond",
  },
  spans: { expression: "SpanCount", param: "spans", facetKey: "spans" },
  promptVersion: {
    expression: "LastUsedPromptVersionNumber",
    param: "promptVersion",
    facetKey: "promptVersion",
  },
};

const CUSTOM_FIELDS = ["status", "model", "label"] as const;

/** Every field the dialect answers, as a caller spells it; attribute prefixes aside. */
export const LANGWATCH_QL_TRACE_FILTER_FIELDS: readonly string[] = [
  ...Object.keys(STRING_FIELDS),
  ...Object.keys(NUMBER_FIELDS),
  ...CUSTOM_FIELDS,
].toSorted();

/** The declared expressions, for the drift test against the facet registry. */
export const LANGWATCH_QL_TRACE_FILTER_EXPRESSIONS: Readonly<
  Record<string, LangWatchQLTraceFilterField>
> = { ...STRING_FIELDS, ...NUMBER_FIELDS };

/** `%`, `_` and `\` escaped so only the caller's `*` becomes a LIKE wildcard. */
function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

function isFilterValue(entry: [string, unknown]): entry is [string, LangWatchQLTraceFilterValue] {
  const [, value] = entry;
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

/** Compiles the trace filter language into one LangWatchQL trace-view condition. */

/** Scoped by the views' row policy, so no tenant or window is bound here. */
export function compile({ filter }: { filter: string }): LangWatchQLTraceFilter {
  const ctx: TranslationContext = {
    paramCounter: 0,
    nodeCount: 0,
    params: {},
    timeRange: { from: 0, to: 0 },
  };
  try {
    const sql = translateFilterAst({
      queryText: filter,
      ctx,
      translateTag: (tag, negated, tagCtx) => translateTag(tag, negated, tagCtx),
    });
    if (sql === null) return { kind: "empty" };
    return {
      kind: "compiled",
      sql,
      parameters: Object.fromEntries(Object.entries(ctx.params).filter(isFilterValue)),
    };
  } catch (error) {
    if (error instanceof FilterFieldUnknownError) {
      return {
        kind: "unsupported",
        field: typeof error.meta.field === "string" ? error.meta.field : "",
        supportedFields: LANGWATCH_QL_TRACE_FILTER_FIELDS,
      };
    }
    if (error instanceof FilterValueRefusedError) {
      const field = typeof error.meta.field === "string" ? error.meta.field : "";
      return { kind: "refused", field, reason: error.message };
    }
    throw error;
  }
}

function translateTag(tag: TagToken, negated: boolean, ctx: TranslationContext): string {
  if (tag.field.type === "ImplicitField") return freeText(tag, negated, ctx);
  const name = tag.field.name;
  for (const prefix of [TRACE_ATTRIBUTE_PREFIX, TRACE_ATTRIBUTE_PREFIX_LEGACY]) {
    if (!name.startsWith(prefix)) continue;
    const key = name.slice(prefix.length);
    if (!key) throw new FilterParseError(`${prefix}<key> requires a key after the dot`);
    return attribute({ key, tag, negated, ctx });
  }
  return handlerFor(name)(tag, negated, ctx);
}

function handlerFor(name: string): FieldHandler {
  if (name === "status") return (tag, negated) => status(tag, negated);
  if (name === "model") return (tag, negated, ctx) => model(tag, negated, ctx);
  if (name === "label") return (tag, negated, ctx) => label(tag, negated, ctx);
  if (Object.hasOwn(STRING_FIELDS, name)) {
    const field = STRING_FIELDS[name];
    if (field) return stringEqualityHandler(field.expression, field.param);
  }
  if (Object.hasOwn(NUMBER_FIELDS, name)) {
    const field = NUMBER_FIELDS[name];
    if (field) return numericComparisonHandler(field.expression, field.param);
  }
  throw new FilterFieldUnknownError(
    name,
    [...LANGWATCH_QL_TRACE_FILTER_FIELDS],
    hintForUnknownTraceFilterField({
      field: name,
      knownFields: [...LANGWATCH_QL_TRACE_FILTER_FIELDS],
    }),
  );
}

/** `status:error` only: telling ok from warning needs a column the view lacks. */
function status(tag: TagToken, negated: boolean): string {
  const value = extractStringValue(tag).toLowerCase();
  if (value !== "error") {
    throw new FilterValueRefusedError({
      field: "status",
      reason: `A shorthand filter can only ask for status:error. Ask for "${value}" with a statement instead.`,
    });
  }
  return wrap("ContainsErrorStatus = 1", negated);
}

/** `model:<value>`, `*` wildcards allowed, over the hoisted model list. */
function model(tag: TagToken, negated: boolean, ctx: TranslationContext): string {
  const value = extractStringValue(tag);
  validateValueLength(value);
  const param = nextParam(ctx, "model");
  if (value.includes("*")) {
    ctx.params[param] = escapeLikePattern(value).replace(/\*/g, "%");
    return wrap(`arrayExists(m -> m LIKE {${param}:String}, Models)`, negated);
  }
  ctx.params[param] = value;
  return wrap(`has(Models, {${param}:String})`, negated);
}

/** `label:<value>`: each JSON element decoded, so an escaped label still equals the value. */
function label(tag: TagToken, negated: boolean, ctx: TranslationContext): string {
  const value = extractStringValue(tag);
  validateValueLength(value);
  const param = nextParam(ctx, "label");
  ctx.params[param] = value;
  return wrap(
    `arrayExists(x -> JSONExtractString(x) = {${param}:String}, JSONExtractArrayRaw(Attributes['langwatch.labels']))`,
    negated,
  );
}

function attribute({
  key,
  tag,
  negated,
  ctx,
}: {
  key: string;
  tag: TagToken;
  negated: boolean;
  ctx: TranslationContext;
}): string {
  validateAttributeKey(key);
  const value = extractStringValue(tag);
  validateValueLength(value);
  const keyParam = nextParam(ctx, "attrKey");
  const valueParam = nextParam(ctx, "attrValue");
  ctx.params[keyParam] = key;
  ctx.params[valueParam] = value;
  return wrap(`Attributes[{${keyParam}:String}] = {${valueParam}:String}`, negated);
}

/**
 * A bare word, against what the trace captured and what it is called. The
 * captured columns carry a content permission, so a key that cannot read
 * captured content has the statement refused by the query policy.
 */
function freeText(tag: TagToken, negated: boolean, ctx: TranslationContext): string {
  const value = extractStringValue(tag);
  validateValueLength(value);
  const param = nextParam(ctx, "text");
  ctx.params[param] = `%${escapeLikePattern(value)}%`;
  const bound = `{${param}:String}`;
  const clause = `(CapturedInput ILIKE ${bound} OR CapturedOutput ILIKE ${bound} OR ifNull(TraceName, '') ILIKE ${bound})`;
  return negated ? `NOT ${clause}` : clause;
}

/** A bound value written as a LangWatchQL literal; quotes and backslashes escaped. */
function literalOf(value: unknown): string {
  if (typeof value === "string") return `'${value.replace(/[\\']/g, "\\$&")}'`;
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  throw new FilterParseError("A filter value cannot be written as a literal");
}

/** Every `{name:Type}` placeholder replaced by its value as a literal. */
export function inlineLangWatchQLParameters(input: {
  sql: string;
  parameters: Readonly<Record<string, unknown>>;
}): string {
  return input.sql.replace(/\{(\w+):\w+\}/g, (_, name: string) => {
    if (!Object.hasOwn(input.parameters, name)) {
      throw new FilterParseError(`No value for the filter parameter ${name}`);
    }
    return literalOf(input.parameters[name]);
  });
}

type ScopedColumn = "Passed" | "Score" | "Label" | "Status" | "ScheduledAt";
type RangeColumn = Extract<ScopedColumn, "Score" | "ScheduledAt">;

/** The numeric expression a range column is compared through over the evaluations view. */
const RANGE_EXPRESSIONS: Readonly<Record<RangeColumn, string>> = {
  Score: "Score",
  ScheduledAt: "toUnixTimestamp64Milli(ScheduledAt)",
};

function isRangeColumn(column: ScopedColumn): column is RangeColumn {
  return column === "Score" || column === "ScheduledAt";
}

const VERDICT_PASSED: Readonly<Record<string, number>> = { pass: 1, fail: 0 };

/** The result columns an evaluator group may name over the evaluations view, by filter field. */
const SCOPED_COLUMNS: ReadonlyMap<string, ScopedColumn> = new Map([
  [EVALUATOR_VERDICT_FIELD, "Passed"],
  ["evaluatorPassed", "Passed"],
  [EVALUATOR_SCORE_FIELD, "Score"],
  [EVALUATOR_LABEL_FIELD, "Label"],
  ["evaluatorStatus", "Status"],
  [EVALUATOR_RUN_AT_FIELD, "ScheduledAt"],
]);

function refuseScope(reason: string): never {
  throw new FilterValueRefusedError({ field: EVALUATOR_FIELD, reason });
}

/** One categorical column's values as `=` or `IN`: alternatives, as the group reads them. */
function scopedMembership(input: {
  column: Exclude<ScopedColumn, RangeColumn>;
  values: readonly string[];
  ctx: TranslationContext;
}): string {
  const bound = input.values.map((value) => {
    const param = nextParam(input.ctx, input.column.toLowerCase());
    if (input.column !== "Passed") {
      validateValueLength(value);
      input.ctx.params[param] = value;
      return `{${param}:String}`;
    }
    const passed = VERDICT_PASSED[value];
    if (passed === undefined) refuseScope("Only a pass or fail verdict is a condition here.");
    input.ctx.params[param] = passed;
    return `{${param}:UInt8}`;
  });
  return bound.length === 1
    ? `${input.column} = ${bound[0]}`
    : `${input.column} IN (${bound.join(", ")})`;
}

/**
 * An evaluator and the results bound to it as one membership in the evaluations view. An
 * excluded result has no single condition there, so it is refused rather than loosened.
 */
function evaluationScope(
  scope: EvaluationScope,
  ctx: TranslationContext,
  negated: boolean,
): string {
  const evaluatorId = extractStringValue(scope.anchor);
  validateValueLength(evaluatorId);
  const evaluatorParam = nextParam(ctx, "evaluatorId");
  ctx.params[evaluatorParam] = evaluatorId;
  if (scope.conditions.some((condition) => condition.negated)) {
    refuseScope("An excluded evaluator result has no condition on the evaluations view.");
  }
  const categorical = new Map<Exclude<ScopedColumn, RangeColumn>, string[]>();
  const conditions = [`EvaluatorId = {${evaluatorParam}:String}`];
  for (const condition of scope.conditions) {
    const column = SCOPED_COLUMNS.get(condition.field);
    if (column === undefined) refuseScope(`${condition.field} is no evaluator result.`);
    if (isRangeColumn(column)) {
      const columnExpr = RANGE_EXPRESSIONS[column];
      conditions.push(
        translateNumericField({ columnExpr, tag: condition.tag, negated: false, ctx }),
      );
      continue;
    }
    const values = categorical.get(column) ?? [];
    values.push(extractStringValue(condition.tag));
    categorical.set(column, values);
  }
  for (const [column, values] of categorical) {
    conditions.push(scopedMembership({ column, values, ctx }));
  }
  const membership = negated ? "NOT IN" : "IN";
  return `TraceId ${membership} (SELECT TraceId FROM evaluations WHERE ${conditions.join(" AND ")})`;
}

/** A lone `evaluator:x` as a membership in x's results; every other tag as the dialect says. */
const statementTag: FieldHandler = (tag, negated, ctx) => {
  if (tag.field.type !== "ImplicitField" && tag.field.name === EVALUATOR_FIELD) {
    return evaluationScope({ anchor: tag, conditions: [] }, ctx, negated);
  }
  return translateTag(tag, negated, ctx);
};

/**
 * The filter as a statement's WHERE conditions over the trace view, values inlined: one per
 * conjunct of its top-level AND chain. A broken or too complex filter is refused by name.
 */
export function compileConditions({ filter }: { filter: string }): LangWatchQLTraceConditions {
  const ctx: TranslationContext = {
    paramCounter: 0,
    nodeCount: 0,
    params: {},
    timeRange: { from: 0, to: 0 },
  };
  try {
    const conjuncts = translateFilterConjuncts({
      queryText: filter,
      ctx,
      translateTag: statementTag,
      translateScope: evaluationScope,
    });
    if (conjuncts === null) return { kind: "empty" };
    const parameters = ctx.params;
    return {
      kind: "compiled",
      conditions: conjuncts.map((sql) => inlineLangWatchQLParameters({ sql, parameters })),
    };
  } catch (error) {
    if (error instanceof FilterFieldUnknownError) {
      return {
        kind: "unsupported",
        field: typeof error.meta.field === "string" ? error.meta.field : "",
        supportedFields: LANGWATCH_QL_TRACE_FILTER_FIELDS,
      };
    }
    if (error instanceof FilterValueRefusedError) {
      const field = typeof error.meta.field === "string" ? error.meta.field : "";
      return { kind: "refused", field, reason: error.message };
    }
    if (error instanceof FilterParseError || error instanceof FilterTooComplexError) {
      return { kind: "refused", field: "", reason: error.message };
    }
    throw error;
  }
}
