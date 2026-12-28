import {
  type FieldDef,
  type FieldHandler,
  FilterFieldUnknownError,
  FilterParseError,
  FilterTooComplexError,
  MAX_FILTER_NODE_COUNT,
  type LiqeQuery,
  type LogicalExpressionToken,
  type ParenthesizedExpressionToken,
  parseTraceQuerySyntax,
  splitOnQuotes,
  type TagToken,
  type UnaryOperatorToken,
  type TranslationContext,
  unjudgeableInstantEvalTags,
} from "@langwatch/trace-contract";

import {
  type AndChain,
  buildAndChain,
  type EvaluationScope,
} from "./trace-query-evaluation-scope.rules.ts";
import { boundedSubquery, wrapMembership } from "./trace-query-subquery.rules.ts";
import { hintForUnknownTraceFilterField } from "./trace-query-unknown-field.rules.ts";
import {
  EVENT_ATTRIBUTE_PREFIX,
  EVENT_ATTRIBUTE_PREFIX_LEGACY,
  MAX_VALUE_LENGTH,
  SPAN_ATTRIBUTE_PREFIX,
  TRACE_ATTRIBUTE_PREFIX,
  TRACE_ATTRIBUTE_PREFIX_LEGACY,
  extractStringValue,
  nextParam,
  validateAttributeKey,
  validateValueLength,
  wrap,
} from "./trace-query-values.rules.ts";

const MAX_PARAM_COUNT = 50;

/**
 * How many free-text terms the transcript-content search will carry. A
 * handful is a search; dozens is a scan of `log_records` wearing a query's
 * clothes, and the trace-level filter still applies every one of them.
 */
const MAX_CONTENT_TERMS = 8;

/** Compiles an evaluator and the results bound to it as one evaluation, or its complement. */
type EvaluationScopeTranslator = (
  scope: EvaluationScope,
  ctx: TranslationContext,
  negated: boolean,
) => string;

/**
 * Translates trace filters to ClickHouse SQL with value binding and free text.
 */

/** Whether an OR joins any two branches of the query, at any depth. */
function containsOrOperator(node: LiqeQuery): boolean {
  switch (node.type) {
    case "LogicalExpression": {
      const logExpr = node as LogicalExpressionToken;
      return (
        logExpr.operator.operator === "OR" ||
        containsOrOperator(logExpr.left) ||
        containsOrOperator(logExpr.right)
      );
    }
    case "UnaryOperator":
      return containsOrOperator((node as UnaryOperatorToken).operand);
    case "ParenthesizedExpression":
      return containsOrOperator((node as ParenthesizedExpressionToken).expression);
    default:
      return false;
  }
}

/**
 * Walk the query, pushing every positively-asserted bare word onto `terms`.
 * A negated branch contributes nothing: excluding a word cannot also be a
 * search for it.
 */
function collectFreeTextTerms(node: LiqeQuery, negated: boolean, terms: string[]): void {
  switch (node.type) {
    case "Tag": {
      terms.push(...freeTextTermsOf(node as TagToken, negated));
      return;
    }
    case "LogicalExpression": {
      const logExpr = node as LogicalExpressionToken;
      collectFreeTextTerms(logExpr.left, negated, terms);
      collectFreeTextTerms(logExpr.right, negated, terms);
      return;
    }
    case "UnaryOperator": {
      const unary = node as UnaryOperatorToken;
      const isNeg = unary.operator === "NOT" || unary.operator === "-";
      collectFreeTextTerms(unary.operand, negated !== isNeg, terms);
      return;
    }
    case "ParenthesizedExpression":
      collectFreeTextTerms((node as ParenthesizedExpressionToken).expression, negated, terms);
      return;
    default:
      return;
  }
}

/**
 * Extracts bare search words; empty if not a literal term.
 */
function freeTextTermsOf(tag: TagToken, negated: boolean): string[] {
  if (negated || tag.field.type !== "ImplicitField") return [];
  if (tag.expression.type !== "LiteralExpression") return [];
  const value = extractStringValue(tag);
  return value.length > 0 ? [value] : [];
}

function translateNode({
  node,
  negated,
  ctx,
  translateTag,
  translateScope,
}: {
  node: LiqeQuery;
  negated: boolean;
  ctx: TranslationContext;
  translateTag: FieldHandler;
  translateScope: EvaluationScopeTranslator | undefined;
}): string {
  ctx.nodeCount++;
  if (ctx.nodeCount > MAX_FILTER_NODE_COUNT) {
    throw new FilterTooComplexError({ maxNodes: MAX_FILTER_NODE_COUNT });
  }

  const branch = (side: LiqeQuery, sideNegated: boolean): string =>
    translateNode({ node: side, negated: sideNegated, ctx, translateTag, translateScope });

  switch (node.type) {
    case "EmptyExpression":
      return "1 = 1";

    case "Tag":
      return translateTag(node as TagToken, negated, ctx);

    case "LogicalExpression": {
      const logExpr = node as LogicalExpressionToken;
      const isOr = logExpr.operator.operator === "OR";
      const chain = translateScope && !isOr ? buildAndChain(logExpr) : null;
      if (chain && translateScope) {
        return translateAndChain({ chain, negated, ctx, branch, translateScope });
      }
      // De Morgan: under a NOT, AND and OR trade places (#9806).
      const op = isOr !== negated ? "OR" : "AND";
      return `(${branch(logExpr.left, negated)} ${op} ${branch(logExpr.right, negated)})`;
    }

    case "UnaryOperator": {
      const unary = node as UnaryOperatorToken;
      const isNeg = unary.operator === "NOT" || unary.operator === "-";
      return branch(unary.operand, negated !== isNeg);
    }

    case "ParenthesizedExpression": {
      const paren = node as ParenthesizedExpressionToken;
      return `(${branch(paren.expression, negated)})`;
    }

    default:
      throw new FilterParseError(`Unsupported query syntax: ${(node as { type: string }).type}`);
  }
}

/**
 * An AND chain read once from its top: the bound evaluator group, if any, as
 * one condition, ANDed with the chain's other operands walked as usual. Under
 * a NOT each part is negated and they are ORed, the group kept whole (#9806).
 */
function translateAndChain({
  chain,
  negated,
  ctx,
  branch,
  translateScope,
}: {
  chain: AndChain;
  negated: boolean;
  ctx: TranslationContext;
  branch: (side: LiqeQuery, sideNegated: boolean) => string;
  translateScope: EvaluationScopeTranslator;
}): string {
  // The chain's own node is already counted; its nested AND nodes and the
  // bound group are not walked, so they are counted here.
  ctx.nodeCount += chain.nodeCount - 1;
  if (ctx.nodeCount > MAX_FILTER_NODE_COUNT) {
    throw new FilterTooComplexError({ maxNodes: MAX_FILTER_NODE_COUNT });
  }
  const parts = [
    ...(chain.scope ? [translateScope(chain.scope, ctx, negated)] : []),
    ...chain.rest.map((operand) => branch(operand, negated)),
  ];
  const op = negated ? "OR" : "AND";
  const [first = negated ? "1 = 0" : "1 = 1", ...others] = parts;
  if (others.length === 0) return `(${first})`;
  return others.reduce((acc, part) => `(${acc} ${op} ${part})`, first);
}

/** Whether a trace holds a value: `has:user`, `none:attribute.<k>`. */
const EXISTENCE_FIELDS: ReadonlySet<string> = new Set(["has", "none"]);

/** Whether an existence check asks about a field or a trace attribute hidden from the viewer. */
function probesHidden({
  tag,
  isHiddenAttribute,
  isHiddenField,
}: {
  tag: TagToken;
  isHiddenAttribute: (key: string) => boolean;
  isHiddenField: (field: string) => boolean;
}): boolean {
  const value = extractStringValue(tag);
  const target = fieldTargetOf(value);
  return target.kind === "attribute" ? isHiddenAttribute(target.key) : isHiddenField(value);
}

/** One tag of the `trace_summaries` dialect, its plain fields looked up in `fieldDefs`. */
export function translateTraceTag({
  tag,
  negated,
  ctx,
  fieldDefs,
  searchContent = true,
  isHiddenAttribute = () => false,
  isHiddenEventAttribute = isHiddenAttribute,
  isHiddenField = () => false,
}: {
  tag: TagToken;
  negated: boolean;
  ctx: TranslationContext;
  fieldDefs: ReadonlyMap<string, FieldDef>;
  /** False for a viewer under a content protection: free text then skips captured I/O. */
  searchContent?: boolean;
  /** Attribute keys whose values the viewer may not read, on a trace or span and on an event. */
  isHiddenAttribute?: (key: string) => boolean;
  isHiddenEventAttribute?: (key: string) => boolean;
  /** Named fields whose one attribute is restricted from the viewer. */
  isHiddenField?: (field: string) => boolean;
}): string {
  if (tag.field.type === "ImplicitField") {
    return translateFreeText({ tag, negated, ctx, searchContent });
  }

  const fieldName = tag.field.name;

  const isHiddenByName = EXISTENCE_FIELDS.has(fieldName)
    ? probesHidden({ tag, isHiddenAttribute, isHiddenField })
    : isHiddenField(fieldName);
  if (isHiddenByName) return negated ? "1 = 1" : "0 = 1";

  const attribute = fieldTargetOf(fieldName);
  if (attribute.kind === "attribute") {
    // A value the viewer may not read is never matched; negated, nothing is excluded by it.
    const isHidden =
      attribute.translate === translateEventAttribute ? isHiddenEventAttribute : isHiddenAttribute;
    if (isHidden(attribute.key)) return negated ? "1 = 1" : "0 = 1";
    return attribute.translate({ attrKey: attribute.key, tag, negated, ctx });
  }

  // `.get()` — own keys only. A plain-object index would resolve a field named
  // `constructor` / `toString` / `__proto__` off `Object.prototype`, sail past
  // this guard, and persist a filter no reader can evaluate.
  const def = fieldDefs.get(fieldName);

  if (!def) {
    throw new FilterFieldUnknownError(
      fieldName,
      [...fieldDefs.keys()],
      hintForUnknownTraceFilterField({ field: fieldName, knownFields: [...fieldDefs.keys()] }),
    );
  }

  return def.toClickHouse(tag, negated, ctx);
}

type AttributeTranslator = (input: {
  attrKey: string;
  tag: TagToken;
  negated: boolean;
  ctx: TranslationContext;
}) => string;

/**
 * The attribute a namespaced field names. `trace.attribute.<k>` and `span.attribute.<k>` are
 * canonical; `attribute.<k>` and `event.<k>` (one dot) stay as aliases for saved queries, and
 * the bare `event` field keeps routing to the static handler map.
 */
function fieldTargetOf(
  fieldName: string,
): { kind: "attribute"; key: string; translate: AttributeTranslator } | { kind: "field" } {
  const routes: [string, AttributeTranslator][] = [
    [TRACE_ATTRIBUTE_PREFIX, translateTraceAttribute],
    [SPAN_ATTRIBUTE_PREFIX, translateSpanAttribute],
    [EVENT_ATTRIBUTE_PREFIX, translateEventAttribute],
    [TRACE_ATTRIBUTE_PREFIX_LEGACY, translateTraceAttribute],
    [EVENT_ATTRIBUTE_PREFIX_LEGACY, translateEventAttribute],
  ];
  for (const [prefix, translate] of routes) {
    if (prefix === EVENT_ATTRIBUTE_PREFIX_LEGACY && fieldName === "event") continue;
    if (fieldName.startsWith(prefix)) {
      return { kind: "attribute", key: fieldName.slice(prefix.length), translate };
    }
  }
  return { kind: "field" };
}

function translateTraceAttribute({
  attrKey,
  tag,
  negated,
  ctx,
}: {
  attrKey: string;
  tag: TagToken;
  negated: boolean;
  ctx: TranslationContext;
}): string {
  if (!attrKey) {
    throw new FilterParseError("trace.attribute.<key> requires a key after the dot");
  }
  validateAttributeKey(attrKey);
  const value = extractStringValue(tag);
  validateValueLength(value);
  const pKey = nextParam(ctx, "attrKey");
  const pVal = nextParam(ctx, "attrValue");
  ctx.params[pKey] = attrKey;
  ctx.params[pVal] = value;
  return wrap(`Attributes[{${pKey}:String}] = {${pVal}:String}`, negated);
}

/**
 * Matches span events with Attributes[<key>]=<value> via partition-pruned subquery.
 */
function translateEventAttribute({
  attrKey,
  tag,
  negated,
  ctx,
}: {
  attrKey: string;
  tag: TagToken;
  negated: boolean;
  ctx: TranslationContext;
}): string {
  if (!attrKey) {
    throw new FilterParseError("event.attribute.<key> requires a key after the dot");
  }
  validateAttributeKey(attrKey);
  const value = extractStringValue(tag);
  validateValueLength(value);
  const pKey = nextParam(ctx, "eventAttrKey");
  const pVal = nextParam(ctx, "eventAttrValue");
  ctx.params[pKey] = attrKey;
  ctx.params[pVal] = value;
  return wrapMembership(
    boundedSubquery(
      "stored_spans",
      "StartTime",
      `arrayExists(attrs -> attrs[{${pKey}:String}] = {${pVal}:String}, \`Events.Attributes\`)`,
    ),
    negated,
  );
}

/**
 * Matches spans with SpanAttributes[<key>]=<value> via partition-pruned subquery.
 */
function translateSpanAttribute({
  attrKey,
  tag,
  negated,
  ctx,
}: {
  attrKey: string;
  tag: TagToken;
  negated: boolean;
  ctx: TranslationContext;
}): string {
  if (!attrKey) {
    throw new FilterParseError("span.attribute.<key> requires a key after the dot");
  }
  validateAttributeKey(attrKey);
  const value = extractStringValue(tag);
  validateValueLength(value);
  const pKey = nextParam(ctx, "spanAttrKey");
  const pVal = nextParam(ctx, "spanAttrValue");
  ctx.params[pKey] = attrKey;
  ctx.params[pVal] = value;
  return wrapMembership(
    boundedSubquery(
      "stored_spans",
      "StartTime",
      `SpanAttributes[{${pKey}:String}] = {${pVal}:String}`,
    ),
    negated,
  );
}

function translateFreeText({
  tag,
  negated,
  ctx,
  searchContent,
}: {
  tag: TagToken;
  negated: boolean;
  ctx: TranslationContext;
  searchContent: boolean;
}): string {
  const value = extractStringValue(tag);
  validateValueLength(value);
  const paramName = nextParam(ctx, "freeText");
  ctx.params[paramName] = `%${value}%`;
  const p = `{${paramName}:String}`;

  // Span names are part of free text, not just captured I/O — often the
  // only place a tool/agent identifier appears. TraceName covers the root
  // span off trace_summaries; the subquery covers every other span via
  // stored_spans.SpanName. Both branches evaluate to a definite true/false,
  // never NULL (parity suite pins this), keeping three-valued logic unchanged.
  const content = searchContent ? `ComputedInput ILIKE ${p} OR ComputedOutput ILIKE ${p} OR ` : "";
  const own = `${content}ifNull(TraceName, '') ILIKE ${p}`;
  const spans = boundedSubquery("stored_spans", "StartTime", `SpanName ILIKE ${p}`);
  // Negated by De Morgan, so the span membership is a `NOT IN` the tenant guard admits.
  return negated ? `(NOT (${own}) AND ${wrapMembership(spans, true)})` : `(${own} OR ${spans})`;
}

/**
 * Normalizes query spacing for compatibility with liqe parser; quoted values keep their spaces.
 */
export function normalizeQuery(s: string): string {
  return splitOnQuotes(s)
    .map((segment) =>
      segment.quoted
        ? segment.text
        : segment.text.replace(/([)\]])(?=(?:AND|OR|NOT)\b)/gi, "$1 ").replace(/[ \t]{2,}/g, " "),
    )
    .join("")
    .trim();
}

/**
 * Extracts positive free-text terms, excluding OR queries and structured tags.
 */
export function extractFreeTextTerms(queryText: string): string[] {
  const trimmed = normalizeQuery(queryText);
  if (!trimmed) return [];

  let ast: LiqeQuery;
  try {
    ast = parseTraceQuerySyntax(trimmed);
  } catch {
    return [];
  }

  // Content search joins terms with AND, which can't express a disjunction,
  // so a query carrying OR anywhere contributes NO content terms — the
  // branch is skipped and search falls back to the trace-level filter,
  // which does translate OR correctly. Fewer matches beats wrong ones:
  // 'checkout OR refund' must never be answered as 'checkout AND refund'.
  if (containsOrOperator(ast)) return [];

  const terms: string[] = [];
  collectFreeTextTerms(ast, false, terms);
  // Each term becomes its own positionCaseInsensitive over transcript
  // bodies, so count and width decide the subquery's cost. Past either
  // bound the content branch is dropped whole, not truncated — the terms
  // are ANDed, so a prefix would answer a narrower question and return
  // sessions that don't match the rest. Same call as the OR case above.
  if (terms.length > MAX_CONTENT_TERMS) return [];
  if (terms.some((term) => term.length > MAX_VALUE_LENGTH)) return [];
  return terms;
}

/**
 * The language's boolean structure, compiled with the tag translator given:
 * a second dialect over other tables supplies its own `translateTag`. Null
 * for an empty query, and the parameters land on `ctx.params`.
 */
export function translateFilterAst({
  queryText,
  ctx,
  translateTag,
  translateScope,
}: {
  queryText: string;
  ctx: TranslationContext;
  translateTag: FieldHandler;
  /**
   * Compile an evaluator and the result conditions beside it as one
   * evaluation. Only the `trace_summaries` dialect has the evaluator fields.
   */
  translateScope?: EvaluationScopeTranslator;
}): string | null {
  const trimmed = normalizeQuery(queryText);
  if (!trimmed) return null;

  let ast: LiqeQuery;
  try {
    ast = parseTraceQuerySyntax(trimmed);
  } catch {
    throw new FilterParseError("Invalid filter syntax");
  }

  if (ast.type === "EmptyExpression") return null;
  // Read off the tree compiled below, so each eval chip occurrence is checked on its own.
  if (ctx.evalRuns) ctx.unjudgeableEvalTags = unjudgeableInstantEvalTags(ast);

  const sql = translateNode({ node: ast, negated: false, ctx, translateTag, translateScope });

  if (Object.keys(ctx.params).length > MAX_PARAM_COUNT) {
    throw new FilterParseError("Too many filter conditions");
  }

  return sql;
}

/** The node a query's outer parentheses wrap, which change nothing at the top. */
function unwrapParentheses(node: LiqeQuery): LiqeQuery {
  return node.type === "ParenthesizedExpression"
    ? unwrapParentheses((node as ParenthesizedExpressionToken).expression)
    : node;
}

/**
 * The query's top-level AND chain compiled one conjunct each, so a caller can write them as a
 * statement's WHERE conditions; the evaluator group of the chain is one conjunct. Null for an
 * empty query; the parameters land on `ctx.params` as in `translateFilterAst`.
 */
export function translateFilterConjuncts({
  queryText,
  ctx,
  translateTag,
  translateScope,
}: {
  queryText: string;
  ctx: TranslationContext;
  translateTag: FieldHandler;
  translateScope: EvaluationScopeTranslator;
}): string[] | null {
  const trimmed = normalizeQuery(queryText);
  if (!trimmed) return null;
  let ast: LiqeQuery;
  try {
    ast = parseTraceQuerySyntax(trimmed);
  } catch {
    throw new FilterParseError("Invalid filter syntax");
  }
  if (ast.type === "EmptyExpression") return null;
  const root = unwrapParentheses(ast);
  const branch = (node: LiqeQuery): string =>
    translateNode({ node, negated: false, ctx, translateTag, translateScope });
  const isChain =
    root.type === "LogicalExpression" &&
    (root as LogicalExpressionToken).operator.operator !== "OR";
  if (!isChain) return [branch(root)];
  const chain = buildAndChain(root as LogicalExpressionToken);
  ctx.nodeCount += chain.nodeCount;
  if (ctx.nodeCount > MAX_FILTER_NODE_COUNT) {
    throw new FilterTooComplexError({ maxNodes: MAX_FILTER_NODE_COUNT });
  }
  const conjuncts = [
    ...(chain.scope ? [translateScope(chain.scope, ctx, false)] : []),
    ...chain.rest.map(branch),
  ];
  if (Object.keys(ctx.params).length > MAX_PARAM_COUNT) {
    throw new FilterParseError("Too many filter conditions");
  }
  return conjuncts;
}
