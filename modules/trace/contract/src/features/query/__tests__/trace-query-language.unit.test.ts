import type {
  LiqeQuery,
  LiteralExpressionToken,
  LogicalExpressionToken,
  RangeExpressionToken,
  TagToken,
} from "liqe";
import { describe, expect, it } from "vitest";

import {
  analyzeOrGroups,
  buildFacetDisplayLookup,
  buildFacetStateLookup,
  getFacetValues,
  extractRangeValue,
  type OrGroup,
  type OrGroupAnalysis,
  describeAstProblem,
  displayStateFor,
  getFacetValueState,
} from "../trace-query-analysis.ts";
import {
  addSameFieldOrValue,
  addToOrGroupAtLocation,
  removeFacetValueFromQuery,
  removeFieldFromQuery,
  removeNodeAtLocation,
  setFacetValueAtLocation,
  setRangeInQuery,
  swapOperatorAtLocation,
  toggleFacetInQuery,
} from "../trace-query-mutations.ts";
import { ParseError, parse, serialize, stripAtSigils } from "../trace-query-parser.ts";

function expressionValueOf(tag: TagToken): unknown {
  return "value" in tag.expression ? tag.expression.value : undefined;
}

function locationOf(query: string, fragment: string): { start: number; end: number } {
  const start = query.indexOf(fragment);
  if (start < 0) {
    throw new Error(`Fragment ${fragment} not found in ${query}`);
  }

  return { start, end: start + fragment.length };
}

function parseTag(query: string): TagToken {
  const ast = parse(query);
  expect(ast.type).toBe("Tag");

  if (ast.type !== "Tag") {
    throw new Error(`Expected a Tag for ${query}`);
  }

  return ast;
}

function parseLiteralTag(query: string): TagToken & { expression: LiteralExpressionToken } {
  const tag = parseTag(query);
  expect(tag.expression.type).toBe("LiteralExpression");

  if (tag.expression.type !== "LiteralExpression") {
    throw new Error(`Expected a literal Tag for ${query}`);
  }

  return { ...tag, expression: tag.expression };
}

function parseRangeTag(query: string): TagToken & { expression: RangeExpressionToken } {
  const tag = parseTag(query);
  expect(tag.expression.type).toBe("RangeExpression");

  if (tag.expression.type !== "RangeExpression") {
    throw new Error(`Expected a range Tag for ${query}`);
  }

  return { ...tag, expression: tag.expression };
}

function firstGroup(analysis: OrGroupAnalysis): OrGroup {
  expect(analysis.groups).not.toHaveLength(0);
  const group = analysis.groups.at(0);

  if (!group) {
    throw new Error("Expected an OR group");
  }

  return group;
}

describe("stripAtSigils", () => {
  describe("given a sigil at the start of a token", () => {
    it("removes the sigil at the start of the string", () => {
      expect(stripAtSigils("@status:error")).toBe("status:error");
    });

    it("removes the sigil after whitespace", () => {
      expect(stripAtSigils("status:error AND @model:gpt-5-mini")).toBe(
        "status:error AND model:gpt-5-mini",
      );
    });

    it("removes the sigil after an opening parenthesis", () => {
      expect(stripAtSigils("(@status:error)")).toBe("(status:error)");
    });
  });

  describe("given a sigil mid-token", () => {
    it("preserves it inside an unquoted value", () => {
      expect(stripAtSigils("user:foo@bar.com")).toBe("user:foo@bar.com");
    });
  });

  describe("given a sigil inside quotes", () => {
    it("preserves it inside a double-quoted string", () => {
      expect(stripAtSigils('user:"foo@bar.com"')).toBe('user:"foo@bar.com"');
    });

    it("preserves it inside a single-quoted string", () => {
      expect(stripAtSigils("user:'foo@bar.com'")).toBe("user:'foo@bar.com'");
    });

    it("strips a sigil after the closing quote", () => {
      expect(stripAtSigils('user:"foo" @model:gpt')).toBe('user:"foo" model:gpt');
    });
  });
});

describe("removeNodeAtLocation", () => {
  describe("given a single tag", () => {
    it("returns an empty query", () => {
      const query = "status:error";
      const { start, end } = locationOf(query, "status:error");
      expect(removeNodeAtLocation({ currentQuery: query, start, end })).toBe("");
    });
  });

  describe("given two AND-joined tags", () => {
    describe("when removing the first tag", () => {
      it("drops the targeted tag and the now-orphaned AND keyword", () => {
        const query = "status:error AND model:gpt-5-mini";
        const { start, end } = locationOf(query, "status:error");
        expect(removeNodeAtLocation({ currentQuery: query, start, end })).toBe("model:gpt-5-mini");
      });
    });
  });

  describe("given two OR-joined tags inside parentheses", () => {
    it("drops the targeted tag and collapses the parenthesised group", () => {
      const query = "(status:error OR status:warning) AND model:gpt-5-mini";
      const { start, end } = locationOf(query, "status:warning");
      // The orphan paren wrapping a single tag is collapsed by the serializer.
      expect(removeNodeAtLocation({ currentQuery: query, start, end })).toBe(
        "status:error AND model:gpt-5-mini",
      );
    });
  });

  describe("given a tag whose location does not match", () => {
    it("leaves the query unchanged", () => {
      const query = "status:error AND model:gpt-5-mini";
      expect(removeNodeAtLocation({ currentQuery: query, start: 999, end: 1000 })).toBe(query);
    });
  });
});

describe("parse with stray sigils", () => {
  describe("given a query with leading sigil", () => {
    it("parses successfully after stripping", () => {
      expect(() => parse("@status:error")).not.toThrow();
    });
  });

  describe("given a partially-typed sigil that the user never accepted", () => {
    it("parses successfully after stripping the trigger", () => {
      expect(() => parse("status:error AND @mod")).not.toThrow();
    });
  });
});

describe("parse LRU cache", () => {
  describe("when the same query is parsed twice", () => {
    it("returns the same AST reference (cache hit)", () => {
      const a = parse("status:error AND model:gpt-5-mini");
      const b = parse("status:error AND model:gpt-5-mini");
      expect(a).toBe(b);
    });

    it("normalizes leading/trailing whitespace before hashing", () => {
      const a = parse("status:error");
      const b = parse("  status:error  ");
      expect(a).toBe(b);
    });

    it("treats sigil-equivalent queries as the same key", () => {
      const a = parse("status:error AND model:gpt");
      const b = parse("@status:error AND @model:gpt");
      expect(a).toBe(b);
    });
  });

  describe("when the query is invalid", () => {
    it("caches the ParseError and re-throws the same instance", () => {
      let firstError: unknown;
      let secondError: unknown;
      try {
        parse('status:"unclosed');
      } catch (e) {
        firstError = e;
      }
      try {
        parse('status:"unclosed');
      } catch (e) {
        secondError = e;
      }
      expect(firstError).toBeInstanceOf(ParseError);
      expect(firstError).toBe(secondError);
    });
  });

  describe("when the cache exceeds capacity", () => {
    it("evicts the least-recently-used entry", () => {
      // Capacity is 8 — write 9 distinct entries, then re-request the first.
      for (let i = 0; i < 9; i++) {
        parse(`status:error AND model:m${i}`);
      }
      const firstAgain = parse("status:error AND model:m0");
      const firstAgainAgain = parse("status:error AND model:m0");
      // First read after eviction returns a fresh AST; the next call rehits.
      expect(firstAgain).toBe(firstAgainAgain);
    });
  });
});

describe("parse operator matrix", () => {
  describe("given a comparison operator", () => {
    it.each([
      [">", "cost:>5", ":>", 5],
      [">=", "cost:>=5", ":>=", 5],
      ["<", "cost:<5", ":<", 5],
      ["<=", "cost:<=5", ":<=", 5],
    ])("parses `%s` as a Tag with the matching liqe operator", (_, query, op, value) => {
      const tag = parseLiteralTag(query);
      expect(tag.operator.operator).toBe(op);
      expect(tag.expression.value).toBe(value);
    });

    it("parses `>=` with a decimal value", () => {
      const tag = parseLiteralTag("cost:>=0.05");
      expect(tag.expression.value).toBe(0.05);
    });

    it("parses two comparisons joined by AND as a LogicalExpression", () => {
      const ast = parse("promptTokens:>=100 AND promptTokens:<=500");
      expect(ast.type).toBe("LogicalExpression");
    });
  });

  describe("given a range-form value", () => {
    it("parses `field:[low TO high]` as a Tag with a RangeExpression", () => {
      const tag = parseRangeTag("cost:[1 TO 10]");
      expect(tag.expression.range.min).toBe(1);
      expect(tag.expression.range.max).toBe(10);
    });

    /** @scenario "Browser editing uses the canonical language locally" */
    it("normalises `1.00` → `1` on round-trip — liqe collapses trailing zeros", () => {
      // Encoded so future-us notice if liqe's number formatting ever changes.
      expect(serialize(parse("cost:[0.01 TO 1.00]"))).toBe("cost:[0.01 TO 1]");
    });

    it("parses negative range bounds", () => {
      const tag = parseRangeTag("evaluatorScore:[-1 TO 1]");
      expect(tag.expression.range.min).toBe(-1);
      expect(tag.expression.range.max).toBe(1);
    });
  });

  describe("given a quoted value", () => {
    it("preserves spaces inside double-quoted values", () => {
      const tag = parseLiteralTag('model:"gpt-4 turbo"');
      expect(tag.expression.value).toBe("gpt-4 turbo");
    });

    /** @scenario "Browser editing uses the canonical language locally" */
    it("keeps parens + whitespace inside quoted values through serialize() (regression)", () => {
      // The post-serialise normaliser collapses whitespace hugging parens
      // (a clause-removal tidy-up); it must NOT reach inside quoted literals.
      // Without quote-awareness `model:"( x )"` round-trips to `model:"(x)"`,
      // silently rewriting the user's search value when an unrelated chip is
      // removed (serialize runs on every clause-removal mutation).
      expect(serialize(parse('model:"( x )"'))).toBe('model:"( x )"');
      expect(serialize(parse('user:"name ( test )"'))).toBe('user:"name ( test )"');
      // A literal boolean word + double spaces inside a quote survive too.
      expect(serialize(parse('user:"a  b AND  c"'))).toBe('user:"a  b AND  c"');
    });

    it("normalises single-quoted values to the same Literal value", () => {
      const single = parseLiteralTag("model:'gpt-4 turbo'");
      const dbl = parseLiteralTag('model:"gpt-4 turbo"');
      expect(single.expression.value).toBe(dbl.expression.value);
    });

    it("parses a bare quoted string as ImplicitField free text", () => {
      const tag = parseLiteralTag('"refund policy"');
      expect(tag.field.type).toBe("ImplicitField");
      expect(tag.expression.value).toBe("refund policy");
    });
  });

  describe("given a wildcard value", () => {
    it.each([
      ["trailing", "model:gpt-*", "gpt-*"],
      ["leading", "model:*-mini", "*-mini"],
      ["middle", "model:gpt*mini", "gpt*mini"],
    ])("parses %s wildcard as a literal value containing `*`", (_, query, expected) => {
      const tag = parseLiteralTag(query);
      expect(tag.expression.value).toBe(expected);
    });
  });

  describe("given special characters in an unquoted value", () => {
    it("accepts `@` mid-value (e.g. emails)", () => {
      const tag = parseLiteralTag("user:foo@bar.com");
      expect(tag.expression.value).toBe("foo@bar.com");
    });

    it("rejects `+` in unquoted values — must be quoted to be safe", () => {
      // Pinned to surface if liqe ever loosens this — users currently MUST
      // quote `user:"foo+a@bar.com"` for plus-addressing to round-trip.
      expect(() => parse("user:foo+a@bar.com")).toThrow(ParseError);
    });

    /** @scenario "A slash inside an unquoted value is part of the value" */
    it.each([
      ["evaluator:langevals/llm_boolean", "langevals/llm_boolean"],
      ["model:openai/gpt-5", "openai/gpt-5"],
      ["evaluator:ragas/faithfulness/v2", "ragas/faithfulness/v2"],
    ])("reads `%s` as one value", (query, expected) => {
      const tag = parseLiteralTag(query);
      expect(tag.expression.value).toBe(expected);
      expect(tag.location).toEqual({ start: 0, end: query.length });
    });

    /** @scenario "A slash inside an unquoted value is part of the value" */
    it("keeps a slashed value as one term next to another", () => {
      const ast = parse("evaluator:langevals/llm_boolean AND evaluatorVerdict:fail");
      expect(ast.type).toBe("LogicalExpression");
    });

    /** @scenario "A slash inside an unquoted value is part of the value" */
    it("still reads a value opened with a slash as a regex", () => {
      const tag = parse("traceName:/check/") as TagToken;
      expect(tag.expression.type).toBe("RegexExpression");
    });

    /** @scenario "A slash inside an unquoted value is part of the value" */
    it.each([
      ["traceName:/a\\/b/", "/a\\/b/"],
      ["traceName:/api/v1/", "/api/v1/"],
      ["traceName:/[/]/", "/[/]/"],
      ["traceName:/check/i", "/check/i"],
    ])("keeps `%s` a regex with its whole body", (query, expected) => {
      const tag = parse(query) as TagToken;
      expect(tag.expression.type).toBe("RegexExpression");
      expect(expressionValueOf(tag)).toBe(expected);
    });

    /** @scenario "A slash inside an unquoted value is part of the value" */
    it("reads a quoted value with a slash as a quoted literal", () => {
      const tag = parseLiteralTag('model:"openai/gpt-5"');
      expect(tag.expression.value).toBe("openai/gpt-5");
      expect(tag.expression.quoted).toBe(true);
    });

    /** @scenario "A slash inside an unquoted value is part of the value" */
    it("reads a regex, then a slashed value beside it", () => {
      const ast = parse("traceName:/check/ AND model:openai/gpt-5") as LogicalExpressionToken;
      const left = ast.left as TagToken;
      const right = ast.right as TagToken;
      expect(left.expression.type).toBe("RegexExpression");
      expect(right.expression.type).toBe("LiteralExpression");
      expect(expressionValueOf(right)).toBe("openai/gpt-5");
    });

    /** @scenario "A slash inside an unquoted value is part of the value" */
    it("keeps a regex after a unary minus, and a hyphen inside a value literal", () => {
      const negated = parse("-traceName:/check/");
      expect(JSON.stringify(negated)).toContain("RegexExpression");
      expect(parseLiteralTag("model:gpt-/mini").expression.value).toBe("gpt-/mini");
    });

    /** @scenario "A slash inside an unquoted value is part of the value" */
    it("leaves a quoted value that spells the stand-in as an escape untouched", () => {
      const ast = parse('model:openai/gpt AND user:"\\ue000"') as LogicalExpressionToken;
      expect(expressionValueOf(ast.left as TagToken)).toBe("openai/gpt");
      expect(expressionValueOf(ast.right as TagToken)).not.toBe("/");
    });

    it("accepts `.` and `_` in field names (e.g. attribute paths)", () => {
      const tag = parseLiteralTag("attribute.langwatch.user_id:abc");
      expect(tag.field.type).toBe("Field");

      if (tag.field.type !== "Field") {
        throw new Error("Expected an explicit field");
      }

      expect(tag.field.name).toBe("attribute.langwatch.user_id");
    });
  });

  describe("given a boolean operator", () => {
    it("uppercase AND/OR/NOT are recognised as boolean operators", () => {
      const a = parse("status:error AND model:gpt-5-mini");
      expect(a.type).toBe("LogicalExpression");
      const o = parse("status:error OR model:gpt-5-mini");
      expect(o.type).toBe("LogicalExpression");
      const n = parse("NOT status:error");
      expect(n.type).toBe("UnaryOperator");
    });

    it("lowercase `and` parses as a free-text token, not an operator", () => {
      // Documented limitation — booleans are case-sensitive. If this stops
      // being true, the docs and the AI prompt both need to update.
      const ast = parse("status:error and model:gpt-5-mini");
      // Without uppercase AND, liqe collapses adjacent terms into an
      // implicit AND with `and`/`model:gpt-5-mini` as siblings — but the key
      // assertion is that we never get a single Tag with value `error and`.
      expect(ast.type).not.toBe("Tag");
    });

    it("`-` shorthand negation is equivalent to `NOT`", () => {
      const a = parse("-status:error");
      const b = parse("NOT status:error");
      expect(a.type).toBe(b.type);
      expect(a.type).toBe("UnaryOperator");
    });

    it("supports nested NOT around a parenthesised group", () => {
      const ast = parse("NOT (status:error OR status:warning)");
      expect(ast.type).toBe("UnaryOperator");
    });

    it("rejects double NOT", () => {
      // Pinned: `NOT NOT` is a syntax error in liqe. Users have to write
      // the affirmative form (no double-negative shorthand).
      expect(() => parse("NOT NOT status:error")).toThrow(ParseError);
    });

    it("rejects `-` against a parenthesised group — only Tag operands", () => {
      expect(() => parse("-(status:error)")).toThrow(ParseError);
    });
  });
});

describe("parse silent miscarriages — non-obvious shapes the validator must catch", () => {
  describe("given `status: error` (space after colon)", () => {
    it("parses as a LogicalExpression of `status:` (empty) AND `error` (free text)", () => {
      // The user's intent was `status:error` — but the space splits the
      // clause. Liqe parses it without throwing; our `describeAstProblem` is the
      // backstop that surfaces "Missing value after `status:`".
      const ast = parse("status: error");
      expect(ast.type).toBe("LogicalExpression");
      expect(describeAstProblem(ast)).toBe("Missing value after `status:`");
    });
  });

  describe("given `cost:> 5` (space after operator)", () => {
    it("parses as a LogicalExpression of `cost:` (empty) AND `5` (free text)", () => {
      const ast = parse("cost:> 5");
      expect(ast.type).toBe("LogicalExpression");
      expect(describeAstProblem(ast)).toBe("Missing value after `cost:`");
    });
  });

  describe("given `NOT-status:error` (no space after NOT)", () => {
    it("parses as a literal Tag with field name `NOT-status` — not a negation", () => {
      // The user almost certainly meant negation. We can't fix this in the
      // parser, but the field `NOT-status` doesn't exist in SEARCH_FIELDS,
      // so the backend would 422. This test pins the silent-failure shape.
      const tag = parseLiteralTag("NOT-status:error");
      expect(tag.field.type).toBe("Field");

      if (tag.field.type !== "Field") {
        throw new Error("Expected an explicit field");
      }

      expect(tag.field.name).toBe("NOT-status");
    });
  });

  describe("given a trailing colon with no value", () => {
    it("parses as a Tag with EmptyExpression — describeAstProblem rejects with the field name", () => {
      const ast = parse("status:");
      expect(describeAstProblem(ast)).toBe("Missing value after `status:`");
    });

    it("rejects mid-clause as well (`status:error AND model:`)", () => {
      const ast = parse("status:error AND model:");
      expect(describeAstProblem(ast)).toBe("Missing value after `model:`");
    });
  });

  describe("given an unparseable mid-edit query", () => {
    it("dangling AND throws", () => {
      expect(() => parse("status:error AND")).toThrow(ParseError);
    });

    it("unmatched opening paren throws", () => {
      expect(() => parse("(status:error")).toThrow(ParseError);
    });

    it("unmatched closing paren throws", () => {
      expect(() => parse("status:error)")).toThrow(ParseError);
    });

    it("unclosed quote throws", () => {
      expect(() => parse("model:'unclosed")).toThrow(ParseError);
    });
  });
});

describe("describeAstProblem", () => {
  describe("given a parseable but semantically empty query", () => {
    it("returns null for a valid Tag", () => {
      expect(describeAstProblem(parse("status:error"))).toBeNull();
    });

    it("returns the field-name error for `field:`", () => {
      expect(describeAstProblem(parse("status:"))).toBe("Missing value after `status:`");
    });

    it("returns the generic error when there is no field name", () => {
      // Hard to reach via the parser (free-text without a value parses as
      // empty), but the validator should still cover the branch.
      const ast: LiqeQuery = {
        type: "Tag",
        field: { type: "ImplicitField" },
        expression: {
          type: "EmptyExpression",
          location: { start: 0, end: 0 },
        },
        operator: {
          type: "ComparisonOperator",
          operator: ":",
          location: { start: 0, end: 0 },
        },
        location: { start: 0, end: 0 },
      };

      expect(describeAstProblem(ast)).toBe("Missing value after `:`");
    });

    it("recurses into NOT operands", () => {
      expect(describeAstProblem(parse("NOT status:"))).toBe("Missing value after `status:`");
    });

    it("recurses into both arms of a LogicalExpression", () => {
      expect(describeAstProblem(parse("status:error AND model:"))).toBe(
        "Missing value after `model:`",
      );
    });

    it("recurses into parenthesised groups", () => {
      expect(describeAstProblem(parse("(status:error AND model:) OR origin:application"))).toBe(
        "Missing value after `model:`",
      );
    });
  });
});

describe("getFacetValues", () => {
  describe("given a query with mixed includes / excludes for the same field", () => {
    it("returns each value bucketed by negation", () => {
      const ast = parse("status:error AND status:warning AND -status:ok");
      expect(getFacetValues(ast, "status")).toEqual({
        include: ["error", "warning"],
        exclude: ["ok"],
      });
    });
  });

  describe("given a query that doesn't mention the field", () => {
    it("returns empty arrays", () => {
      const ast = parse("status:error");
      expect(getFacetValues(ast, "model")).toEqual({
        include: [],
        exclude: [],
      });
    });
  });

  describe("given a NOT around a parenthesised OR group", () => {
    it("flips every inner value to exclude", () => {
      const ast = parse("NOT (status:error OR status:warning)");
      expect(getFacetValues(ast, "status")).toEqual({
        include: [],
        exclude: ["error", "warning"],
      });
    });
  });

  describe("given an ImplicitField (free text)", () => {
    it("ignores the free-text token — only field-tagged values count", () => {
      const ast = parse("refund AND status:error");
      expect(getFacetValues(ast, "status")).toEqual({
        include: ["error"],
        exclude: [],
      });
    });
  });

  describe("given a range expression for the same field", () => {
    it("ignores the non-literal value (range bounds aren't facet values)", () => {
      const ast = parse("cost:[1 TO 10] AND status:error");
      expect(getFacetValues(ast, "cost")).toEqual({ include: [], exclude: [] });
    });
  });
});

describe("extractRangeValue", () => {
  describe("given a `[low TO high]` range", () => {
    it("returns both bounds", () => {
      expect(extractRangeValue(parse("cost:[1 TO 10]"), "cost")).toEqual({
        from: 1,
        to: 10,
      });
    });
  });

  describe("given a `>=` comparison", () => {
    it("returns only the `from` bound", () => {
      expect(extractRangeValue(parse("cost:>=5"), "cost")).toEqual({ from: 5 });
    });
  });

  describe("given a `<` comparison", () => {
    it("returns only the `to` bound", () => {
      expect(extractRangeValue(parse("duration:<5000"), "duration")).toEqual({
        to: 5000,
      });
    });
  });

  describe("given a negated comparison (NOT cost:>5)", () => {
    it("returns null — the helper deliberately ignores excluded ranges", () => {
      expect(extractRangeValue(parse("NOT cost:>5"), "cost")).toBeNull();
    });
  });

  describe("given a non-numeric value masquerading as a comparison", () => {
    it("returns null without throwing", () => {
      // `cost:>abc` — liqe parses but value isn't a number; we shouldn't
      // produce a NaN-bearing range.
      expect(() => extractRangeValue(parse("cost:abc"), "cost")).not.toThrow();
      expect(extractRangeValue(parse("cost:abc"), "cost")).toBeNull();
    });
  });

  describe("when the field is missing", () => {
    it("returns null", () => {
      expect(extractRangeValue(parse("status:error"), "cost")).toBeNull();
    });
  });
});

describe("toggleFacetInQuery", () => {
  describe("given an empty query", () => {
    it("appends the clause as-is when transitioning neutral → include", () => {
      expect(
        toggleFacetInQuery({
          currentQuery: "",
          fieldName: "status",
          value: "error",
          currentState: "neutral",
        }),
      ).toBe("status:error");
    });

    it("quotes a value with a slash so the result parses (model ids)", () => {
      const query = toggleFacetInQuery({
        currentQuery: "",
        fieldName: "model",
        value: "anthropic/claude-sonnet-4-6",
        currentState: "neutral",
      });
      expect(query).toBe('model:"anthropic/claude-sonnet-4-6"');
      // The bug was a runtime ParseError on the unquoted slash — assert
      // the produced query actually parses, not just that it looks quoted.
      expect(() => parse(query)).not.toThrow();
    });

    it("escapes embedded quotes in the value", () => {
      const query = toggleFacetInQuery({
        currentQuery: "",
        fieldName: "label",
        value: 'he said "hi"',
        currentState: "neutral",
      });
      expect(query).toBe('label:"he said \\"hi\\""');
      expect(() => parse(query)).not.toThrow();
    });
  });

  describe("given the value is currently included", () => {
    it("flips include → exclude (rewrites the same value as `NOT`)", () => {
      expect(
        toggleFacetInQuery({
          currentQuery: "status:error",
          fieldName: "status",
          value: "error",
          currentState: "include",
        }),
      ).toBe("NOT status:error");
    });
  });

  describe("given the value is currently excluded", () => {
    it("collapses back to neutral (drops the clause entirely)", () => {
      expect(
        toggleFacetInQuery({
          currentQuery: "NOT status:error",
          fieldName: "status",
          value: "error",
          currentState: "exclude",
        }),
      ).toBe("");
    });
  });

  describe("given other clauses in the query", () => {
    it("appends with AND when the query already has content", () => {
      expect(
        toggleFacetInQuery({
          currentQuery: "model:gpt-5-mini",
          fieldName: "status",
          value: "error",
          currentState: "neutral",
        }),
      ).toBe("model:gpt-5-mini AND status:error");
    });

    it("removes only the targeted value, leaving siblings intact", () => {
      expect(
        toggleFacetInQuery({
          currentQuery: "status:error AND status:warning",
          fieldName: "status",
          value: "error",
          currentState: "exclude",
        }),
      ).toBe("status:warning");
    });
  });

  describe("when the value contains spaces", () => {
    it("quotes the value when appending", () => {
      expect(
        toggleFacetInQuery({
          currentQuery: "",
          fieldName: "errorMessage",
          value: "rate limit",
          currentState: "neutral",
        }),
      ).toBe('errorMessage:"rate limit"');
    });
  });

  describe("when the value contains embedded double-quotes", () => {
    it("escapes inner quotes so the result round-trips through liqe", () => {
      // `He said "no"` would otherwise produce malformed liqe and
      // bail the splice. Escaping inner `"` keeps the value intact.
      const out = toggleFacetInQuery({
        currentQuery: "",
        fieldName: "errorMessage",
        value: 'He said "no"',
        currentState: "neutral",
      });
      expect(out).toBe('errorMessage:"He said \\"no\\""');
      expect(() => parse(out)).not.toThrow();
    });
  });

  describe("when the value contains a backslash", () => {
    it("escapes the backslash so it survives round-tripping", () => {
      const out = toggleFacetInQuery({
        currentQuery: "",
        fieldName: "path",
        value: "C:\\foo\\bar",
        currentState: "neutral",
      });
      expect(out).toBe('path:"C:\\\\foo\\\\bar"');
    });
  });
});

describe("setRangeInQuery", () => {
  describe("given an empty query", () => {
    it("inserts the range clause", () => {
      expect(
        setRangeInQuery({
          currentQuery: "",
          fieldName: "cost",
          from: "1",
          to: "10",
        }),
      ).toBe("cost:[1 TO 10]");
    });
  });

  describe("when the field already has a range", () => {
    it("replaces the existing range rather than stacking another one", () => {
      expect(
        setRangeInQuery({
          currentQuery: "cost:[1 TO 5]",
          fieldName: "cost",
          from: "1",
          to: "10",
        }),
      ).toBe("cost:[1 TO 10]");
    });

    it("replaces an existing comparison with the new range", () => {
      expect(
        setRangeInQuery({
          currentQuery: "cost:>5",
          fieldName: "cost",
          from: "1",
          to: "10",
        }),
      ).toBe("cost:[1 TO 10]");
    });
  });

  describe("given unrelated clauses in the query", () => {
    it("preserves the unrelated clauses and appends the range with AND", () => {
      expect(
        setRangeInQuery({
          currentQuery: "status:error",
          fieldName: "cost",
          from: "1",
          to: "10",
        }),
      ).toBe("status:error AND cost:[1 TO 10]");
    });
  });
});

describe("removeFieldFromQuery", () => {
  describe("when the field is the only clause", () => {
    it("returns the empty string", () => {
      expect(
        removeFieldFromQuery({
          currentQuery: "status:error",
          fieldName: "status",
        }),
      ).toBe("");
    });
  });

  describe("when the field appears multiple times", () => {
    it("drops every value of the field", () => {
      expect(
        removeFieldFromQuery({
          currentQuery: "status:error AND status:warning AND model:gpt-5-mini",
          fieldName: "status",
        }),
      ).toBe("model:gpt-5-mini");
    });
  });

  describe("when the field doesn't appear", () => {
    it("returns the query unchanged via round-trip serialisation", () => {
      // Exact string can drift via serialiser whitespace; what matters is
      // that no clauses were dropped.
      const result = removeFieldFromQuery({
        currentQuery: "status:error AND model:gpt-5-mini",
        fieldName: "cost",
      });
      expect(result).toBe("status:error AND model:gpt-5-mini");
    });
  });

  describe("when the input is unparseable mid-edit", () => {
    it("returns the original string rather than throwing", () => {
      expect(
        removeFieldFromQuery({
          currentQuery: "status:error AND",
          fieldName: "status",
        }),
      ).toBe("status:error AND");
    });
  });
});

describe("removeFacetValueFromQuery", () => {
  describe("when only the targeted value matches", () => {
    it("drops just that one value", () => {
      expect(
        removeFacetValueFromQuery({
          currentQuery: "status:error AND status:warning",
          fieldName: "status",
          value: "error",
        }),
      ).toBe("status:warning");
    });
  });

  describe("when the value is the only clause", () => {
    it("returns the empty string", () => {
      expect(
        removeFacetValueFromQuery({
          currentQuery: "status:error",
          fieldName: "status",
          value: "error",
        }),
      ).toBe("");
    });
  });

  describe("when the value isn't present", () => {
    it("leaves the query as-is", () => {
      expect(
        removeFacetValueFromQuery({
          currentQuery: "status:error",
          fieldName: "status",
          value: "warning",
        }),
      ).toBe("status:error");
    });
  });
});

describe("buildFacetStateLookup", () => {
  describe("given an empty AST", () => {
    it("returns an empty map", () => {
      const map = buildFacetStateLookup(parse(""));
      expect(map.size).toBe(0);
    });
  });

  describe("given a query with includes and excludes", () => {
    it("indexes both inclusion and exclusion states by `field|value`", () => {
      const map = buildFacetStateLookup(
        parse("status:error AND -model:gpt-5-mini AND origin:application"),
      );
      expect(map.get("status|error")).toBe("include");
      expect(map.get("model|gpt-5-mini")).toBe("exclude");
      expect(map.get("origin|application")).toBe("include");
      expect(map.get("status|warning")).toBeUndefined();
    });
  });

  describe("given a query with NOT-wrapped tags", () => {
    it("marks them as exclude", () => {
      const map = buildFacetStateLookup(parse("NOT status:error"));
      expect(map.get("status|error")).toBe("exclude");
    });
  });

  describe("when used as a lookup-table for sidebar rows", () => {
    it("returns `neutral` (via fallback) for unseen field/value pairs", () => {
      const map = buildFacetStateLookup(parse("status:error"));
      const get = (field: string, value: string) => map.get(`${field}|${value}`) ?? "neutral";
      expect(get("status", "error")).toBe("include");
      expect(get("status", "warning")).toBe("neutral");
      expect(get("model", "gpt-5-mini")).toBe("neutral");
    });
  });
});

describe("buildFacetDisplayLookup", () => {
  const statesOf = (query: string) => Object.fromEntries(buildFacetDisplayLookup(parse(query)));

  describe("given a term a group makes optional", () => {
    /** @scenario "A value a group in the search bar makes optional is marked as in group" */
    it.each([
      ["NOT (status:error AND model:x)", ["status|error", "model|x"], "grouped-exclude"],
      ["NOT (status:error model:x)", ["status|error", "model|x"], "grouped-exclude"],
      ["-status:error OR NOT model:x", ["status|error", "model|x"], "grouped-exclude"],
      ["status:error OR model:x", ["status|error", "model|x"], "grouped-include"],
      ["NOT (NOT (status:error OR model:x))", ["status|error", "model|x"], "grouped-include"],
      [
        "(status:error AND model:a) OR (status:ok AND model:b)",
        ["status|error", "model|a", "status|ok", "model|b"],
        "grouped-include",
      ],
      ["status:error OR timeout", ["status|error"], "grouped-include"],
      ["NOT (model:a AND model:b)", ["model|a", "model|b"], "grouped-exclude"],
      [
        "(status:error AND user:u1) OR status:ok",
        ["status|error", "user|u1", "status|ok"],
        "grouped-include",
      ],
      [
        "NOT (status:error AND (status:ok OR model:x))",
        ["status|error", "status|ok", "model|x"],
        "grouped-exclude",
      ],
    ])("marks every term of %s as %s", (query, keys, state) => {
      const states = statesOf(query);
      for (const key of keys) expect(states[key]).toBe(state);
    });

    it("keeps a required term beside the group marked", () => {
      const states = statesOf("(status:error OR model:x) AND user:u1");
      expect(states).toEqual({
        "status|error": "grouped-include",
        "model|x": "grouped-include",
        "user|u1": "include",
      });
    });
  });

  describe("given a required term that also sits in a group", () => {
    it.each([
      "status:error AND (status:error OR model:x)",
      "(status:error OR model:x) AND status:error",
    ])("keeps it included in %s", (query) => {
      expect(statesOf(query)).toEqual({ "status|error": "include", "model|x": "grouped-include" });
    });
  });

  describe("given a term every branch of a group requires", () => {
    it.each([
      [
        "(status:error AND model:a) OR (status:error AND model:b)",
        { "status|error": "include", "model|a": "grouped-include", "model|b": "grouped-include" },
      ],
      [
        "(NOT status:error AND model:a) OR (NOT status:error AND model:b)",
        { "status|error": "exclude", "model|a": "grouped-include", "model|b": "grouped-include" },
      ],
      [
        "NOT (status:error OR model:a) OR NOT (status:error OR model:b)",
        { "status|error": "exclude", "model|a": "grouped-exclude", "model|b": "grouped-exclude" },
      ],
      [
        "NOT ((status:error OR model:a) AND (status:error OR model:b))",
        { "status|error": "exclude", "model|a": "grouped-exclude", "model|b": "grouped-exclude" },
      ],
      [
        "user:u1 AND ((status:error AND model:a) OR (status:error AND model:b))",
        {
          "user|u1": "include",
          "status|error": "include",
          "model|a": "grouped-include",
          "model|b": "grouped-include",
        },
      ],
    ])("keeps it marked in %s", (query, expected) => {
      expect(statesOf(query)).toEqual(expected);
    });

    it.each([
      "(status:error AND model:a) OR (NOT status:error AND model:b)",
      "(NOT status:error AND model:a) OR (status:error AND model:b)",
      "NOT status:error OR (status:error AND model:x)",
    ])("leaves it grouped, signed as a click reads it, when %s uses it both ways", (query) => {
      expect(statesOf(query)["status|error"]).toBe("grouped-include");
    });
  });

  describe("given a term the query both negates as required and names plainly", () => {
    it.each([
      ["NOT status:error AND (status:error OR model:x)", "grouped-include"],
      ["(status:error OR model:x) AND NOT status:error", "grouped-include"],
      ["status:error AND NOT status:error", "include"],
      ["NOT status:error AND status:error", "include"],
    ])("signs it in %s as a click reads it, %s", (query, state) => {
      expect(statesOf(query)["status|error"]).toBe(state);
    });
  });

  describe("when a row's display state is read beside the state its click reads", () => {
    it.each([
      "NOT (status:error AND model:x)",
      "status:error OR model:x",
      "-status:error OR NOT model:x",
      "(NOT status:error AND model:a) OR (status:error AND model:b)",
      "NOT status:error OR (status:error AND model:x)",
      "NOT (model:a AND model:b)",
      "NOT status:error AND (status:error OR model:x)",
      "(status:error OR model:x) AND NOT status:error",
      "status:error AND NOT status:error",
      "NOT (evaluator:abc AND evaluatorVerdict:fail)",
      "status:error AND NOT (status:error AND model:x)",
      "NOT ((status:error OR model:x) AND user:u1)",
      "status:error AND model:x",
      "NOT (status:error OR model:x)",
      "status:error OR status:warning",
      "(NOT status:error AND model:a) OR (NOT status:error AND model:b)",
    ])("gives every marked term of %s the sign its click reads", (query) => {
      const ast = parse(query);
      for (const [key, state] of buildFacetDisplayLookup(ast)) {
        const [field = "", value = ""] = key.split("|");
        const clickState = getFacetValueState(ast, field, value);
        expect(clickState).not.toBe("neutral");
        expect({ key, negated: state === "exclude" || state === "grouped-exclude" }).toEqual({
          key,
          negated: clickState === "exclude",
        });
      }
    });
  });

  describe("given terms every result must match", () => {
    /** @scenario "Values every result must match keep their include or exclude mark" */
    it.each([
      ["status:error AND model:x", { "status|error": "include", "model|x": "include" }],
      ["NOT (status:error OR model:x)", { "status|error": "exclude", "model|x": "exclude" }],
      [
        "status:error OR status:warning",
        { "status|error": "include", "status|warning": "include" },
      ],
      [
        "(status:error OR status:ok) AND model:x",
        { "status|error": "include", "status|ok": "include", "model|x": "include" },
      ],
      [
        "user:u1 AND (status:error OR status:ok)",
        { "user|u1": "include", "status|error": "include", "status|ok": "include" },
      ],
      ["NOT status:error", { "status|error": "exclude" }],
    ])("marks %s as before", (query, expected) => {
      expect(statesOf(query)).toEqual(expected);
    });
  });
});

describe("displayStateFor", () => {
  const lookup = buildFacetDisplayLookup(parse("NOT (status:error AND model:x)"));

  it("reads a named row's state from the lookup", () => {
    expect(displayStateFor({ lookup, field: "status", value: "error" })).toBe("grouped-exclude");
  });

  it("reads a row the query does not name as neutral", () => {
    expect(displayStateFor({ lookup, field: "status", value: "ok" })).toBe("neutral");
  });
});

describe("analyzeOrGroups", () => {
  describe("given a query without any OR", () => {
    it("returns an empty analysis", () => {
      const result = analyzeOrGroups(parse("status:error AND model:gpt-5-mini"));
      expect(result.groups).toEqual([]);
      expect(result.memberToGroupId.size).toBe(0);
      expect(result.fieldToGroupIds.size).toBe(0);
    });
  });

  describe("given a same-field OR", () => {
    it("emits one group with one field and two members", () => {
      const result = analyzeOrGroups(parse("status:error OR status:warning"));
      expect(result.groups).toHaveLength(1);
      const g = firstGroup(result);
      expect(g.fields.size).toBe(1);
      expect(g.fields.has("status")).toBe(true);
      expect(g.members).toHaveLength(2);
      expect(g.members.map((m) => m.value).toSorted()).toEqual(["error", "warning"]);
    });
  });

  describe("given a cross-facet OR", () => {
    it("emits one group whose fields span both Tags", () => {
      const result = analyzeOrGroups(parse("status:error OR model:gpt-5-mini"));
      expect(result.groups).toHaveLength(1);
      const g = firstGroup(result);
      expect(g.fields.size).toBe(2);
      expect(g.fields.has("status")).toBe(true);
      expect(g.fields.has("model")).toBe(true);
    });
  });

  describe("given a NOT-wrapped Tag inside an OR", () => {
    it("marks that member as negated, peers as not-negated", () => {
      const result = analyzeOrGroups(parse("status:error OR NOT model:gpt-5-mini"));
      const members = firstGroup(result).members;
      expect(members).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: "status", negated: false }),
          expect.objectContaining({ field: "model", negated: true }),
        ]),
      );
    });

    it("does NOT thread an outer NOT down to inner members (KNOWN LIMITATION)", () => {
      // KNOWN LIMITATION: walker doesn't track negation in OR groups. Sidebar reads
      // it via `buildFacetStateLookup`, so styling works. Pinned for deliberate changes.
      const result = analyzeOrGroups(parse("NOT (status:error OR status:warning)"));
      const members = firstGroup(result).members;
      expect(members.every((m) => m.negated === false)).toBe(true);
    });
  });

  describe("given a multi-arm OR", () => {
    it("flattens nested ORs into a single group", () => {
      const result = analyzeOrGroups(parse("status:error OR status:warning OR model:gpt-5-mini"));
      expect(result.groups).toHaveLength(1);
      const g = firstGroup(result);
      expect(g.members).toHaveLength(3);
      expect(g.fields.size).toBe(2);
    });

    it("flattens parenthesised OR shapes as one group", () => {
      // `((a OR b) OR c)` and `(a OR (b OR c))` collapse to the same
      // shape — the visualiser doesn't care which way liqe nested it.
      const a = analyzeOrGroups(parse("(a:1 OR b:2) OR c:3"));
      const b = analyzeOrGroups(parse("a:1 OR (b:2 OR c:3)"));
      expect(firstGroup(a).members).toHaveLength(3);
      expect(firstGroup(b).members).toHaveLength(3);
    });
  });

  describe("given an AND boundary inside an OR", () => {
    it("treats the AND-wrapped subtree as opaque (no members from inside)", () => {
      // `(a AND b) OR c:3`: the analyzer sees an OR LogicalExpression
      // and walks members, but stops at AND. Only `c:3` makes it in,
      // so the group has 1 member — below the >1 threshold, no group
      // emitted.
      const result = analyzeOrGroups(
        parse("(origin:application AND status:error) OR model:gpt-5-mini"),
      );
      expect(result.groups).toEqual([]);
    });
  });

  describe("given multiple disjoint OR groups", () => {
    it("emits one group per OR scope, each with its own id", () => {
      const result = analyzeOrGroups(
        parse("(status:error OR model:gpt-5-mini) AND (origin:application OR origin:simulation)"),
      );
      expect(result.groups).toHaveLength(2);
      const ids = new Set(result.groups.map((g) => g.id));
      expect(ids.size).toBe(2);
    });

    it("registers a field that appears in multiple groups under fieldToGroupIds", () => {
      // `status` appears in both OR groups — fieldToGroupIds must hold
      // both ids so a row in either group lights up correctly. (This
      // is the regression Copilot caught on the singular `fieldToGroupId`.)
      const result = analyzeOrGroups(
        parse("(status:error OR model:gpt-5-mini) AND (status:warning OR origin:application)"),
      );
      const statusGroups = result.fieldToGroupIds.get("status");
      expect(statusGroups).toBeDefined();
      if (!statusGroups) {
        throw new Error("Expected status group ids");
      }

      expect(statusGroups).toHaveLength(2);
      expect(new Set(statusGroups)).toEqual(new Set(result.groups.map((g) => g.id)));
    });
  });

  describe("given non-Tag contents", () => {
    it("ignores ImplicitField (free text) members", () => {
      // `"refund" OR status:error` — the bare quoted free-text Tag is
      // ImplicitField. It contributes no member; the group falls below
      // the >1 threshold and is dropped.
      const result = analyzeOrGroups(parse('"refund" OR status:error'));
      expect(result.groups).toEqual([]);
    });

    it("ignores non-literal expressions (range bounds)", () => {
      // `cost:[1 TO 10] OR status:error` — the range expression is
      // skipped, leaving only the status member; group dropped.
      const result = analyzeOrGroups(parse("cost:[1 TO 10] OR status:error"));
      expect(result.groups).toEqual([]);
    });
  });

  describe("given a cross-facet OR group's memberToGroupId map", () => {
    it("keys members by `${field}|${value}` resolving to the group id", () => {
      const result = analyzeOrGroups(parse("status:error OR model:gpt-5-mini"));
      const id = firstGroup(result).id;
      expect(result.memberToGroupId.get("status|error")).toBe(id);
    });

    it("returns undefined for non-member field/value pairs", () => {
      const result = analyzeOrGroups(parse("status:error OR model:gpt-5-mini"));
      expect(result.memberToGroupId.get("status|warning")).toBeUndefined();
    });
  });

  describe("given an unparenthesised top-level OR", () => {
    it("emits a group whose location covers the full query", () => {
      const query = "status:error OR model:gpt-5-mini";
      const result = analyzeOrGroups(parse(query));
      const g = firstGroup(result);
      expect(g.start).toBe(0);
      expect(g.end).toBe(query.length);
    });
  });
});

describe("addToOrGroupAtLocation", () => {
  describe("given an empty query", () => {
    it("returns an empty input unchanged", () => {
      expect(
        addToOrGroupAtLocation({
          currentQuery: "",
          groupStart: 0,
          groupEnd: 0,
          fieldName: "status",
          value: "error",
        }),
      ).toBe("");
    });

    it("returns whitespace-only input unchanged", () => {
      expect(
        addToOrGroupAtLocation({
          currentQuery: "   ",
          groupStart: 0,
          groupEnd: 0,
          fieldName: "status",
          value: "error",
        }),
      ).toBe("   ");
    });
  });

  describe("given an invalid location", () => {
    it("returns the query unchanged when start === end", () => {
      const q = "status:error OR model:gpt-5-mini";
      expect(
        addToOrGroupAtLocation({
          currentQuery: q,
          groupStart: 5,
          groupEnd: 5,
          fieldName: "x",
          value: "y",
        }),
      ).toBe(q);
    });

    it("returns the query unchanged when end < start", () => {
      const q = "status:error OR model:gpt-5-mini";
      expect(
        addToOrGroupAtLocation({
          currentQuery: q,
          groupStart: 10,
          groupEnd: 5,
          fieldName: "x",
          value: "y",
        }),
      ).toBe(q);
    });
  });

  describe("given a top-level OR group", () => {
    it("appends ` OR field:value` after the group's end", () => {
      const query = "status:error OR model:gpt-5-mini";
      const ast = analyzeOrGroups(parse(query));
      const g = firstGroup(ast);
      expect(
        addToOrGroupAtLocation({
          currentQuery: query,
          groupStart: g.start,
          groupEnd: g.end,
          fieldName: "origin",
          value: "app",
        }),
      ).toBe("status:error OR model:gpt-5-mini OR origin:app");
    });
  });

  describe("given a parenthesised OR group", () => {
    it("splices ` OR field:value` inside the parens", () => {
      const query = "(status:error OR model:gpt-5-mini) AND name:bar";
      const ast = analyzeOrGroups(parse(query));
      const g = firstGroup(ast);
      // `g.start..g.end` covers the inner OR LogicalExpression — the
      // splice lands before the closing `)` so parens stay balanced
      // and the AND clause stays intact.
      const result = addToOrGroupAtLocation({
        currentQuery: query,
        groupStart: g.start,
        groupEnd: g.end,
        fieldName: "origin",
        value: "app",
      });
      expect(result).toBe("(status:error OR model:gpt-5-mini OR origin:app) AND name:bar");
    });
  });

  describe("given leading whitespace on the query", () => {
    it("offsets the splice point by leading whitespace", () => {
      const query = "  status:error OR model:gpt-5-mini";
      const ast = analyzeOrGroups(parse(query));
      const g = firstGroup(ast);
      expect(
        addToOrGroupAtLocation({
          currentQuery: query,
          groupStart: g.start,
          groupEnd: g.end,
          fieldName: "origin",
          value: "app",
        }),
      ).toBe("  status:error OR model:gpt-5-mini OR origin:app");
    });
  });

  describe("given a value that needs quoting", () => {
    it("quotes values containing spaces", () => {
      const query = "status:error OR status:warning";
      const ast = analyzeOrGroups(parse(query));
      const g = firstGroup(ast);
      expect(
        addToOrGroupAtLocation({
          currentQuery: query,
          groupStart: g.start,
          groupEnd: g.end,
          fieldName: "errorMessage",
          value: "rate limit",
        }),
      ).toBe('status:error OR status:warning OR errorMessage:"rate limit"');
    });
  });
});

describe("addSameFieldOrValue", () => {
  describe("given an empty query", () => {
    describe("when adding the first value of a field", () => {
      it("appends the bare clause — nothing to OR-combine with yet", () => {
        expect(
          addSameFieldOrValue({
            currentQuery: "",
            fieldName: "origin",
            value: "sample",
          }),
        ).toBe("origin:sample");
      });
    });
  });

  describe("given a field that is not yet in the query", () => {
    describe("when adding its first value alongside another field", () => {
      it("AND-appends — a different field narrows, it does not OR", () => {
        expect(
          addSameFieldOrValue({
            currentQuery: "model:gpt-5-mini",
            fieldName: "origin",
            value: "sample",
          }),
        ).toBe("model:gpt-5-mini AND origin:sample");
      });
    });
  });

  describe("given exactly one bare value of the field already present", () => {
    describe("when adding a second value of the same field", () => {
      it("wraps both into a parenthesised same-field OR group", () => {
        // The core bug fix: two values of one field must OR, not AND —
        // a trace's origin can't be both `sample` and `application`.
        const out = addSameFieldOrValue({
          currentQuery: "origin:sample",
          fieldName: "origin",
          value: "application",
        });
        expect(out).toBe("(origin:sample OR origin:application)");
        expect(() => parse(out)).not.toThrow();
      });
    });

    describe("when the field's lone value sits alongside a cross-field AND", () => {
      it("parenthesises the same-field OR so it stays scoped under the AND", () => {
        // CRITICAL precedence guard: `A AND b OR c` binds as
        // `(A AND b) OR c` in liqe, so the same-field OR MUST be
        // parenthesised or it silently widens the whole query.
        const out = addSameFieldOrValue({
          currentQuery: "model:gpt-5-mini AND origin:sample",
          fieldName: "origin",
          value: "application",
        });
        expect(out).toBe("model:gpt-5-mini AND (origin:sample OR origin:application)");
        expect(() => parse(out)).not.toThrow();
      });
    });

    describe("when adding a value that needs quoting", () => {
      it("quotes the new value inside the group", () => {
        const out = addSameFieldOrValue({
          currentQuery: "model:gpt-5-mini",
          fieldName: "model",
          value: "anthropic/claude-sonnet-4-6",
        });
        // `model` already has one bare value → wrap into a group.
        expect(out).toBe('(model:gpt-5-mini OR model:"anthropic/claude-sonnet-4-6")');
        expect(() => parse(out)).not.toThrow();
      });
    });

    describe("when the existing lone value needs quoting", () => {
      it("re-quotes the existing value canonically inside the group", () => {
        const out = addSameFieldOrValue({
          currentQuery: 'errorMessage:"rate limit"',
          fieldName: "errorMessage",
          value: "timeout",
        });
        expect(out).toBe('(errorMessage:"rate limit" OR errorMessage:timeout)');
        expect(() => parse(out)).not.toThrow();
      });
    });
  });

  describe("given the field's lone value is negated", () => {
    describe("when adding a positive value of the same field", () => {
      it("AND-appends rather than folding a NOT into an OR group", () => {
        // `(NOT origin:sample OR origin:application)` reads ambiguously
        // and the facet UI never produces it — leave the exclude alone.
        const out = addSameFieldOrValue({
          currentQuery: "NOT origin:sample",
          fieldName: "origin",
          value: "application",
        });
        expect(out).toBe("NOT origin:sample AND origin:application");
        expect(() => parse(out)).not.toThrow();
      });
    });
  });

  describe("given the field already has a same-field OR group", () => {
    describe("when adding a third value", () => {
      it("falls back to AND-append — the splice path owns the third value", () => {
        // Once the OR group exists, the store routes through
        // `addToOrGroupAtLocation`; this helper is only the 1→2 step, so
        // it must NOT try to re-wrap a value that's already OR-grouped.
        const out = addSameFieldOrValue({
          currentQuery: "(origin:sample OR origin:application)",
          fieldName: "origin",
          value: "api",
        });
        expect(out).toBe("(origin:sample OR origin:application) AND origin:api");
        expect(() => parse(out)).not.toThrow();
      });
    });
  });

  describe("given the same-field OR sits inside an evaluator group", () => {
    describe("when adding a second value of a normal facet", () => {
      it("wraps only the bare facet value, leaving the evaluator group intact", () => {
        // Regression guard for the evaluator parens group: the rewrite
        // is location-scoped to the lone `origin` tag, so
        // `(evaluator:X AND evaluatorVerdict:pass)` is untouched.
        const out = addSameFieldOrValue({
          currentQuery: "origin:sample AND (evaluator:eval_1 AND evaluatorVerdict:pass)",
          fieldName: "origin",
          value: "application",
        });
        expect(out).toBe(
          "(origin:sample OR origin:application) AND (evaluator:eval_1 AND evaluatorVerdict:pass)",
        );
        expect(() => parse(out)).not.toThrow();
      });
    });
  });

  describe("given an unparseable mid-edit query", () => {
    it("returns the original string rather than throwing", () => {
      expect(
        addSameFieldOrValue({
          currentQuery: "origin:sample AND",
          fieldName: "origin",
          value: "application",
        }),
      ).toBe("origin:sample AND");
    });
  });

  describe("given the field appears multiple times via AND (hand-typed)", () => {
    it("AND-appends — only a single lone value is safe to fold", () => {
      const out = addSameFieldOrValue({
        currentQuery: "origin:sample AND origin:application",
        fieldName: "origin",
        value: "api",
      });
      expect(out).toBe("origin:sample AND origin:application AND origin:api");
    });
  });
});

describe("addSameFieldOrValue removal round-trips (collapse via removeFacetValueFromQuery)", () => {
  describe("given a three-value same-field OR group with a sibling AND", () => {
    describe("when one value is removed (3 → 2)", () => {
      it("keeps the parenthesised OR group", () => {
        const out = removeFacetValueFromQuery({
          currentQuery: "(origin:sample OR origin:application OR origin:api) AND model:gpt-5-mini",
          fieldName: "origin",
          value: "api",
        });
        expect(out).toBe("(origin:sample OR origin:application) AND model:gpt-5-mini");
        expect(() => parse(out)).not.toThrow();
      });
    });
  });

  describe("given a two-value same-field OR group with a sibling AND", () => {
    describe("when one value is removed (2 → 1)", () => {
      it("collapses to a bare tag with no stray parens or dangling OR", () => {
        const out = removeFacetValueFromQuery({
          currentQuery: "model:gpt-5-mini AND (origin:sample OR origin:application)",
          fieldName: "origin",
          value: "application",
        });
        expect(out).toBe("model:gpt-5-mini AND origin:sample");
        expect(() => parse(out)).not.toThrow();
      });
    });
  });

  describe("given a two-value same-field OR group as the whole query", () => {
    describe("when the last-but-one value is removed (2 → 1)", () => {
      it("collapses to a bare tag without parens", () => {
        const out = removeFacetValueFromQuery({
          currentQuery: "(origin:sample OR origin:application)",
          fieldName: "origin",
          value: "application",
        });
        expect(out).toBe("origin:sample");
        expect(() => parse(out)).not.toThrow();
      });
    });

    describe("when the final value is removed (1 → 0)", () => {
      it("returns the empty query", () => {
        const out = removeFacetValueFromQuery({
          currentQuery: "origin:sample",
          fieldName: "origin",
          value: "sample",
        });
        expect(out).toBe("");
      });
    });
  });
});

describe("setFacetValueAtLocation", () => {
  describe("given an empty query", () => {
    it("returns an empty input unchanged", () => {
      expect(
        setFacetValueAtLocation({
          currentQuery: "",
          start: 0,
          end: 0,
          newValue: "x",
        }),
      ).toBe("");
    });

    it("returns whitespace-only input unchanged", () => {
      expect(
        setFacetValueAtLocation({
          currentQuery: "   ",
          start: 0,
          end: 0,
          newValue: "x",
        }),
      ).toBe("   ");
    });
  });

  describe("given a single Tag", () => {
    it("replaces the value while preserving the field name", () => {
      const query = "status:error";
      const { start, end } = locationOf(query, "status:error");
      expect(
        setFacetValueAtLocation({
          currentQuery: query,
          start,
          end,
          newValue: "warning",
        }),
      ).toBe("status:warning");
    });
  });

  describe("given a NOT-wrapped Tag", () => {
    it("preserves the leading NOT outside the swapped span", () => {
      // Tag.location covers only `status:error` — `NOT ` is outside the
      // [start, end), so the splice keeps the negation intact.
      const query = "NOT status:error";
      const { start, end } = locationOf(query, "status:error");
      expect(
        setFacetValueAtLocation({
          currentQuery: query,
          start,
          end,
          newValue: "warning",
        }),
      ).toBe("NOT status:warning");
    });

    it("preserves the leading `-` shorthand negation", () => {
      const query = "-status:error";
      const { start, end } = locationOf(query, "status:error");
      expect(
        setFacetValueAtLocation({
          currentQuery: query,
          start,
          end,
          newValue: "warning",
        }),
      ).toBe("-status:warning");
    });
  });

  describe("given leading whitespace on the query", () => {
    it("offsets the splice point by leading whitespace", () => {
      const query = "  status:error";
      // Tag.location is in trimmed coords, so `start: 0, end: 12`.
      expect(
        setFacetValueAtLocation({
          currentQuery: query,
          start: 0,
          end: 12,
          newValue: "warning",
        }),
      ).toBe("  status:warning");
    });
  });

  describe("given a value that needs quoting", () => {
    it("quotes values containing spaces", () => {
      const query = "errorMessage:foo";
      const { start, end } = locationOf(query, "errorMessage:foo");
      expect(
        setFacetValueAtLocation({
          currentQuery: query,
          start,
          end,
          newValue: "rate limit",
        }),
      ).toBe('errorMessage:"rate limit"');
    });
  });

  describe("given a location that doesn't resolve to a Tag", () => {
    it("returns the query unchanged when no Tag matches", () => {
      const query = "status:error";
      expect(
        setFacetValueAtLocation({
          currentQuery: query,
          start: 999,
          end: 1000,
          newValue: "warning",
        }),
      ).toBe(query);
    });

    it("returns the query unchanged for a range Tag (not a literal)", () => {
      const query = "cost:[1 TO 10]";
      // Liqe's range Tag.location starts at `[`; we know `cost` is a
      // Tag here but its expression is a RangeExpression, not a
      // LiteralExpression — so the swap bails.
      const tag = parseRangeTag(query);
      expect(
        setFacetValueAtLocation({
          currentQuery: query,
          start: tag.location.start,
          end: tag.location.end,
          newValue: "5",
        }),
      ).toBe(query);
    });
  });

  describe("given an unparseable query", () => {
    it("returns the query unchanged rather than throwing", () => {
      const query = "status:error AND";
      expect(
        setFacetValueAtLocation({
          currentQuery: query,
          start: 0,
          end: 12,
          newValue: "warning",
        }),
      ).toBe(query);
    });
  });
});

describe("swapOperatorAtLocation", () => {
  describe("given an empty query", () => {
    it("returns an empty input unchanged", () => {
      expect(swapOperatorAtLocation({ currentQuery: "", start: 0, end: 0 })).toBe("");
    });

    it("returns whitespace-only input unchanged", () => {
      expect(swapOperatorAtLocation({ currentQuery: "   ", start: 0, end: 0 })).toBe("   ");
    });
  });

  describe("given an AND operator", () => {
    it("flips it to OR", () => {
      const query = "status:error AND model:gpt-5-mini";
      const { start, end } = locationOf(query, "AND");
      expect(swapOperatorAtLocation({ currentQuery: query, start, end })).toBe(
        "status:error OR model:gpt-5-mini",
      );
    });
  });

  describe("given an OR operator", () => {
    describe("when swapping the operator", () => {
      it("flips it to AND", () => {
        const query = "status:error OR model:gpt-5-mini";
        const { start, end } = locationOf(query, "OR");
        expect(swapOperatorAtLocation({ currentQuery: query, start, end })).toBe(
          "status:error AND model:gpt-5-mini",
        );
      });
    });
  });

  describe("given mixed-case input at the slice", () => {
    it("normalises uppercase comparison and writes the canonical form", () => {
      // The comparison is case-insensitive so `and`/`AND`/`And` all
      // map; the replacement is always uppercase.
      const query = "status:error and model:gpt-5-mini";
      const { start, end } = locationOf(query, "and");
      expect(swapOperatorAtLocation({ currentQuery: query, start, end })).toBe(
        "status:error OR model:gpt-5-mini",
      );
    });
  });

  describe("given a slice that isn't an operator", () => {
    describe("when swapping the operator", () => {
      it("returns the query unchanged", () => {
        const query = "status:error AND model:gpt-5-mini";
        const { start, end } = locationOf(query, "status");
        expect(swapOperatorAtLocation({ currentQuery: query, start, end })).toBe(query);
      });
    });
  });

  describe("given leading whitespace on the query", () => {
    it("offsets the splice point by leading whitespace", () => {
      // The handler converts liqe-trimmed coords to absolute coords by
      // adding leadingWs before the swap.
      const query = "  status:error AND model:gpt-5-mini";
      // In trimmed coords, AND is at 13..16. The function adds
      // leadingWs (2) → swaps 15..18 in the absolute string.
      expect(
        swapOperatorAtLocation({
          currentQuery: query,
          start: 13,
          end: 16,
        }),
      ).toBe("  status:error OR model:gpt-5-mini");
    });
  });
});
