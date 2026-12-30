/**
 * Two filters compared as the in-memory matcher reads them: a canonical tree keeps what changes
 * a match (fields, operators, values, negation, AND/OR, evaluator groups) and drops quoting,
 * outer parentheses and operand order. Equal trees match the same traces. ADR-258.
 */
import {
  type LiqeQuery,
  type LogicalExpressionToken,
  type ParenthesizedExpressionToken,
  parseTraceQuerySyntax,
  type TagToken,
  type UnaryOperatorToken,
} from "@langwatch/trace-contract";

import { buildAndChain } from "./trace-query-evaluation-scope.rules.ts";
import { normalizeQuery } from "./trace-query.rules.ts";

/** One node of the canonical tree; children are sorted where order does not matter. */
type CanonicalNode =
  | Readonly<{ node: "empty" }>
  | Readonly<{ node: "tag"; field: string; operator: string; value: unknown }>
  | Readonly<{ node: "not"; operand: CanonicalNode }>
  | Readonly<{ node: "or"; operands: readonly CanonicalNode[] }>
  | Readonly<{ node: "and"; scope: CanonicalScope | null; operands: readonly CanonicalNode[] }>;

/** An evaluator and the result conditions an AND chain binds to it. */
type CanonicalScope = Readonly<{ anchor: CanonicalNode; conditions: readonly CanonicalNode[] }>;

const keyOf = (node: CanonicalNode): string => JSON.stringify(node);

function sorted(nodes: readonly CanonicalNode[]): CanonicalNode[] {
  return nodes.toSorted((left, right) => keyOf(left).localeCompare(keyOf(right)));
}

/** A tag's value as the translators read it: `String(value)`, whatever the quoting. */
function valueOf(tag: TagToken): unknown {
  const expression = tag.expression;
  switch (expression.type) {
    case "LiteralExpression":
      return { literal: String(expression.value) };
    case "RegexExpression":
      return { regex: expression.value };
    case "RangeExpression":
      return { range: expression.range };
    default:
      return { other: expression.type };
  }
}

function canonicalTag(tag: TagToken): CanonicalNode {
  return {
    node: "tag",
    field: tag.field.type === "ImplicitField" ? "" : tag.field.name,
    operator: tag.operator.operator,
    value: valueOf(tag),
  };
}

function isNegation(node: UnaryOperatorToken): boolean {
  return node.operator === "NOT" || node.operator === "-";
}

/**
 * Nested chains with no evaluator of their own join their parent; one with a group lends it
 * to a parent that has none. Both keep the conjunction the matcher evaluates.
 */
function joinChain(scope: CanonicalScope | null, operands: CanonicalNode[]): CanonicalNode {
  let bound = scope;
  const flat: CanonicalNode[] = [];
  for (const operand of operands) {
    if (operand.node === "and" && operand.scope === null) {
      flat.push(...operand.operands);
    } else if (operand.node === "and" && bound === null) {
      bound = operand.scope;
      flat.push(...operand.operands);
    } else {
      flat.push(operand);
    }
  }
  const [only] = flat;
  if (bound === null && flat.length === 1 && only) return only;
  return { node: "and", scope: bound, operands: sorted(flat) };
}

function canonicalChain(node: LogicalExpressionToken): CanonicalNode {
  const chain = buildAndChain(node);
  const scope = chain.scope
    ? {
        anchor: canonicalTag(chain.scope.anchor),
        conditions: sorted(
          chain.scope.conditions.map((condition) => {
            const tag = canonicalTag(condition.tag);
            return condition.negated ? { node: "not" as const, operand: tag } : tag;
          }),
        ),
      }
    : null;
  return joinChain(scope, chain.rest.map(canonical));
}

function orOperands(node: CanonicalNode): CanonicalNode[] {
  return node.node === "or" ? [...node.operands] : [node];
}

function canonical(node: LiqeQuery): CanonicalNode {
  switch (node.type) {
    case "EmptyExpression":
      return { node: "empty" };
    case "Tag":
      return canonicalTag(node as TagToken);
    case "ParenthesizedExpression":
      return canonical((node as ParenthesizedExpressionToken).expression);
    case "UnaryOperator": {
      const unary = node as UnaryOperatorToken;
      const operand = canonical(unary.operand);
      return isNegation(unary) ? { node: "not", operand } : operand;
    }
    case "LogicalExpression": {
      const logical = node as LogicalExpressionToken;
      if (logical.operator.operator !== "OR") return canonicalChain(logical);
      const operands = [
        ...orOperands(canonical(logical.left)),
        ...orOperands(canonical(logical.right)),
      ];
      return { node: "or", operands: sorted(operands) };
    }
    default:
      return {
        node: "tag",
        field: "",
        operator: "",
        value: { other: (node as { type: string }).type },
      };
  }
}

/** A filter's canonical tree as text, or that it does not parse. */
export type CanonicalTraceFilterTree =
  | Readonly<{ kind: "tree"; tree: string }>
  | Readonly<{ kind: "unparsed" }>;

export function canonicalTraceFilterTree(filter: string): CanonicalTraceFilterTree {
  try {
    return { kind: "tree", tree: keyOf(canonical(parseTraceQuerySyntax(normalizeQuery(filter)))) };
  } catch {
    return { kind: "unparsed" };
  }
}

/** Whether two filters parse to the same canonical tree; an unparseable one is never the same. */
export function sameTraceFilterTree(input: { left: string; right: string }): boolean {
  const left = canonicalTraceFilterTree(input.left);
  const right = canonicalTraceFilterTree(input.right);
  return left.kind === "tree" && right.kind === "tree" && left.tree === right.tree;
}
