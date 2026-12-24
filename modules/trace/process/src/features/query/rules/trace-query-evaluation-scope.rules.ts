import {
  EVALUATOR_FIELD,
  EVALUATOR_LABEL_FIELD,
  EVALUATOR_RUN_AT_FIELD,
  EVALUATOR_SCORE_FIELD,
  EVALUATOR_VERDICT_FIELD,
  type InMemoryTrace,
  type LiqeQuery,
  type LogicalExpressionToken,
  type TagToken,
  type TraceQueryEvaluationRun,
  type TranslationContext,
  type UnaryOperatorToken,
  UNSUPPORTED,
  type Unsupported,
} from "@langwatch/trace-contract";

import type { TraceQueryFieldsService } from "../services/trace-query-fields.service.ts";
import { evaluatorRunAtExpression } from "./trace-query-fields.rules.ts";
import { latestEvaluationRunsSubquery, wrapMembership } from "./trace-query-subquery.rules.ts";
import { translateNumericField, translateStringField } from "./trace-query-translators.rules.ts";
import { extractStringValue, nextParam, validateValueLength } from "./trace-query-values.rules.ts";

/**
 * Binds an evaluator's result to that evaluator: within one AND chain naming
 * exactly one evaluator, its verdict, score, label and run-time conditions
 * hold on that evaluator's own latest runs.
 * @see https://github.com/langwatch/tasks/issues/918
 */

/**
 * The result fields a named evaluator binds, keyed by field name, each with
 * the facet its SQL expression comes from. `evaluatorStatus` is typed by hand;
 * `evaluatorPassed` is the old name of `evaluatorVerdict`.
 */
const SCOPED_FACET_KEY_BY_FIELD: ReadonlyMap<string, string> = new Map([
  [EVALUATOR_VERDICT_FIELD, "evaluatorVerdict"],
  [EVALUATOR_SCORE_FIELD, "evaluatorScore"],
  [EVALUATOR_LABEL_FIELD, "evaluatorLabel"],
  [EVALUATOR_RUN_AT_FIELD, EVALUATOR_RUN_AT_FIELD],
  ["evaluatorStatus", "evaluatorStatus"],
  ["evaluatorPassed", "evaluatorVerdict"],
]);

/** A result condition bound to the evaluator, kept or excluded. */
interface ScopedCondition {
  /** The chain operand: the tag, or the NOT around it. */
  node: LiqeQuery;
  tag: TagToken;
  /** The tag's field, one of {@link SCOPED_FACET_KEY_BY_FIELD}'s keys. */
  field: string;
  negated: boolean;
  /** AST nodes this condition spans: the tag, plus its NOT when negated. */
  nodeCount: number;
}

/** The evaluator and the result conditions bound to it. */
export interface EvaluationScope {
  anchor: TagToken;
  conditions: ScopedCondition[];
}

/** One AND chain, flattened, with its evaluator group when it has one. */
export interface AndChain {
  /** Null when the chain names no evaluator, more than one, or no result. */
  scope: EvaluationScope | null;
  /** The operands outside the group, compiled as they always were. */
  rest: LiqeQuery[];
  /**
   * AST nodes the chain's AND nodes and the bound group span, so the
   * complexity ceiling counts exactly what the tag-by-tag walk counted.
   */
  nodeCount: number;
}

/**
 * The AND chain rooted at `node`, which must not be an OR. Callers walk
 * `rest` without re-reading its nested AND nodes as chains of their own: a
 * chain's binding is decided once, here.
 */
export function buildAndChain(node: LogicalExpressionToken): AndChain {
  const operands = andOperands(node);
  const andNodes = operands.length - 1;
  const anchors = operands.filter(isAnchor);
  const conditions = anchors.length === 1 ? operands.flatMap(scopedConditionsOf) : [];
  if (conditions.length === 0) return { scope: null, rest: operands, nodeCount: andNodes };

  const scope: EvaluationScope = { anchor: anchors[0] as TagToken, conditions };

  const bound = new Set<LiqeQuery>([scope.anchor]);
  for (const condition of scope.conditions) bound.add(condition.node);
  const boundNodes = scope.conditions.reduce((sum, c) => sum + c.nodeCount, 1);
  return {
    scope,
    rest: operands.filter((operand) => !bound.has(operand)),
    nodeCount: andNodes + boundNodes,
  };
}

/** The operands of an AND chain, without looking inside parentheses. */
function andOperands(node: LiqeQuery): LiqeQuery[] {
  if (node.type !== "LogicalExpression") return [node];
  const logExpr = node as LogicalExpressionToken;
  if (logExpr.operator.operator === "OR") return [node];
  return [...andOperands(logExpr.left), ...andOperands(logExpr.right)];
}

function isAnchor(node: LiqeQuery): boolean {
  return node.type === "Tag" && fieldNameOf(node as TagToken) === EVALUATOR_FIELD;
}

/** The operand as a bound condition: none, or the one it is. */
function scopedConditionsOf(node: LiqeQuery): ScopedCondition[] {
  if (node.type === "Tag") {
    return conditionsOn(node as TagToken, { node, negated: false, nodeCount: 1 });
  }
  if (node.type !== "UnaryOperator") return [];
  const unary = node as UnaryOperatorToken;
  const isNeg = unary.operator === "NOT" || unary.operator === "-";
  if (!isNeg || unary.operand.type !== "Tag") return [];
  return conditionsOn(unary.operand as TagToken, { node, negated: true, nodeCount: 2 });
}

function conditionsOn(
  tag: TagToken,
  shape: Pick<ScopedCondition, "node" | "negated" | "nodeCount">,
): ScopedCondition[] {
  const field = fieldNameOf(tag);
  return SCOPED_FACET_KEY_BY_FIELD.has(field) ? [{ tag, field, ...shape }] : [];
}

/** The tag's field name, empty for a bare search word. */
function fieldNameOf(tag: TagToken): string {
  return tag.field.type === "ImplicitField" ? "" : tag.field.name;
}

/**
 * The bound group as `evaluation_runs` subqueries over X's latest rows. Negated, its complement:
 * NOT IN the kept runs, or IN a run an excluded condition names; never a NOT the guard refuses.
 */
export function translateEvaluationScope({
  scope,
  ctx,
  fields,
  negated = false,
}: {
  scope: EvaluationScope;
  ctx: TranslationContext;
  fields: TraceQueryFieldsService;
  negated?: boolean;
}): string {
  const evaluatorId = extractStringValue(scope.anchor);
  validateValueLength(evaluatorId);
  const p = nextParam(ctx, "evaluatorId");
  ctx.params[p] = evaluatorId;

  const runsOfX = (predicates: string[]): string =>
    latestEvaluationRunsSubquery({
      timeCol: fields.getTimeColumn("evaluation_runs"),
      scopeWhere: `EvaluatorId = {${p}:String}`,
      innerWhere: predicates.length > 0 ? predicates.join(" AND ") : "1 = 1",
    });

  const keptSql = keptGroups({ scope, fields }).map(({ conditions, anyOf }) => {
    const joined = conditions
      .map((condition) => conditionSql({ condition, ctx, fields }))
      .join(anyOf ? " OR " : " AND ");
    return conditions.length > 1 ? `(${joined})` : joined;
  });
  const kept = runsOfX(keptSql);
  const excluded = scope.conditions
    .filter((c) => c.negated)
    .map((c) => runsOfX([conditionSql({ condition: c, ctx, fields })]));
  if (negated) return `(${[wrapMembership(kept, true), ...excluded].join(" OR ")})`;
  return [kept, ...excluded.map((membership) => wrapMembership(membership, true))].join(" AND ");
}

/**
 * The bound group in memory, mirroring `translateEvaluationScope`. Each
 * condition reuses its field's own in-memory predicate over one evaluation, so
 * the two sides keep reading values the same way.
 */
export function evaluateEvaluationScope({
  scope,
  trace,
  fields,
}: {
  scope: EvaluationScope;
  trace: InMemoryTrace;
  fields: TraceQueryFieldsService;
}): boolean | Unsupported {
  if (trace.evaluations == null) return UNSUPPORTED;
  const evaluatorId = extractStringValue(scope.anchor);
  const runsOfX = trace.evaluations.filter((evaluation) => evaluation.evaluatorId === evaluatorId);
  const holds = (evaluation: TraceQueryEvaluationRun, c: ScopedCondition) =>
    fields.fieldDefByName.get(c.field)?.evaluateInMemory(c.tag, false, {
      ...trace,
      evaluations: [evaluation],
    }) === true;

  const groups = keptGroups({ scope, fields });
  const excluded = scope.conditions.filter((c) => c.negated);
  return (
    runsOfX.some((evaluation) =>
      groups.every(({ conditions, anyOf }) =>
        anyOf
          ? conditions.some((c) => holds(evaluation, c))
          : conditions.every((c) => holds(evaluation, c)),
      ),
    ) && !excluded.some((c) => runsOfX.some((evaluation) => holds(evaluation, c)))
  );
}

/**
 * The kept conditions grouped by facet, in first-seen order. A categorical
 * group is a set of alternatives (`anyOf`); a range group is joined.
 */
function keptGroups({
  scope,
  fields,
}: {
  scope: EvaluationScope;
  fields: TraceQueryFieldsService;
}): { conditions: ScopedCondition[]; anyOf: boolean }[] {
  const groups = new Map<string, { conditions: ScopedCondition[]; anyOf: boolean }>();
  for (const condition of scope.conditions) {
    if (condition.negated) continue;
    const facet = scopedFacet({ field: condition.field, fields });
    const group = groups.get(facet.key) ?? { conditions: [], anyOf: facet.kind !== "range" };
    group.conditions.push(condition);
    groups.set(facet.key, group);
  }
  return [...groups.values()];
}

/**
 * A condition's predicate on one `evaluation_runs` row, always in its kept
 * form: an excluded condition is applied by excluding the rows it matches. A
 * NULL column (no score, no label) matches no row either way.
 */
function conditionSql({
  condition: { tag, field },
  ctx,
  fields,
}: {
  condition: ScopedCondition;
  ctx: TranslationContext;
  fields: TraceQueryFieldsService;
}): string {
  const facet = scopedFacet({ field, fields });
  const args = { columnExpr: facet.expression, tag, negated: false, ctx, name: facet.key };
  return facet.kind === "range" ? translateNumericField(args) : translateStringField(args);
}

/** The run time has no registry facet (it is a link filter, not a sidebar section). */
function scopedFacet({ field, fields }: { field: string; fields: TraceQueryFieldsService }): {
  key: string;
  kind: "categorical" | "range";
  expression: string;
} {
  if (field === EVALUATOR_RUN_AT_FIELD) {
    const expression = evaluatorRunAtExpression(fields.getTimeColumn("evaluation_runs"));
    return { key: EVALUATOR_RUN_AT_FIELD, kind: "range", expression };
  }
  return fields.getExpressionFacet(SCOPED_FACET_KEY_BY_FIELD.get(field) ?? field);
}
