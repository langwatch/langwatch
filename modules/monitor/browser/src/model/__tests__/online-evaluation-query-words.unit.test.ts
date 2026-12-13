/**
 * The words What to evaluate shows for a statement, and the printer that writes edits back.
 * @see modules/monitor/specs/online-evaluation-editor-what-to-evaluate.feature
 */
import { describe, expect, it } from "vitest";

import {
  conditionLabel,
  conditionWords,
  conditionWordsProblem,
  printCondition,
  printStatement,
  withVariable,
  type ConditionWords,
  type QueryParts,
} from "../online-evaluation-query-words.ts";

describe("given the conditions the editor writes", () => {
  const cases: { words: ConditionWords; text: string; label: string }[] = [
    {
      words: { field: "metadata", key: "channel", op: "=", value: "web" },
      text: "Attributes['metadata.channel'] = 'web'",
      label: "Metadata channel = web",
    },
    {
      words: { field: "model", op: "=", value: "gpt-5-mini" },
      text: "has(Models, 'gpt-5-mini')",
      label: "Model = gpt-5-mini",
    },
    {
      words: { field: "trace_name", op: "!=", value: "healthcheck" },
      text: "TraceName != 'healthcheck'",
      label: "Trace name != healthcheck",
    },
    {
      words: { field: "cost", op: ">", value: "0.01" },
      text: "TotalCost > 0.01",
      label: "Cost > $0.01",
    },
    {
      words: { field: "duration", op: ">=", value: "2000" },
      text: "TotalDurationMs >= 2000",
      label: "Duration (ms) >= 2000",
    },
    {
      words: { field: "input", op: "mentions", value: "refund" },
      text: "positionCaseInsensitive(CapturedInput, 'refund') > 0",
      label: "Input mentions refund",
    },
    {
      words: { field: "span", op: "=", value: "issue_refund" },
      text: "TraceId IN (SELECT TraceId FROM spans WHERE SpanName = 'issue_refund')",
      label: "Span name = issue_refund",
    },
  ];

  describe("when each is read as words and printed back", () => {
    /** @scenario "Each vocabulary condition reads as plain words and prints back to the same condition" */
    it("reads as its field, operator and value, and prints back to the same condition", () => {
      for (const { words, text, label } of cases) {
        const printed = printCondition(words);
        expect(printed.text).toBe(text);
        expect(conditionWords(printed)).toEqual(words);
        expect(conditionLabel(printed)).toBe(label);
      }
    });
  });

  describe("when a condition is outside what the editor writes", () => {
    it("names it by its kind, and a custom one as one Custom condition", () => {
      expect(conditionLabel({ kind: "custom", text: "SpanCount * 2 > 9" })).toBe(
        "Custom condition",
      );
      expect(conditionLabel({ kind: "attribute", text: "Attributes['user.id'] = 'x'" })).toBe(
        "Attribute condition",
      );
      expect(conditionWords({ kind: "custom", text: "SpanCount * 2 > 9" })).toBeUndefined();
    });
  });

  describe("when the words are incomplete", () => {
    it("says what is missing before printing", () => {
      expect(conditionWordsProblem({ field: "metadata", op: "=", value: "web", key: "" })).toBe(
        "Name the metadata key.",
      );
      expect(conditionWordsProblem({ field: "cost", op: ">", value: "lots" })).toBe(
        "Write a number.",
      );
      expect(conditionWordsProblem({ field: "model", op: "=", value: " " })).toBe("Write a value.");
    });
  });
});

describe("given a value holding a quote", () => {
  describe("when a metadata condition is printed with it", () => {
    /** @scenario "A value with a quote prints as a safe string literal" */
    it("escapes the quote and reads it back unchanged", () => {
      const words: ConditionWords = { field: "metadata", key: "note", op: "=", value: "it's" };
      const printed = printCondition(words);

      expect(printed.text).toBe("Attributes['metadata.note'] = 'it\\'s'");
      expect(conditionWords(printed)).toEqual(words);
    });
  });
});

describe("given parts with variables and conditions", () => {
  const parts: QueryParts = {
    conditions: [
      { kind: "attribute", text: "Attributes['metadata.channel'] = 'web'" },
      { kind: "custom", text: "SpanCount > 3 OR TotalCost > 1" },
    ],
    variables: [{ name: "input", expression: "CapturedInput" }],
  };

  describe("when a variable whose name is taken is added and the statement printed", () => {
    /** @scenario "Variables print as aliased selections and keep their names unique" */
    it("names it the next free name and selects TraceId first, then each variable aliased", () => {
      const twice = withVariable({
        parts: withVariable({ parts, source: "input" }),
        source: "input",
      });

      expect(twice.variables.map((variable) => variable.name)).toEqual([
        "input",
        "input_2",
        "input_3",
      ]);
      expect(printStatement(twice)).toBe(
        [
          "SELECT TraceId,",
          "  CapturedInput AS input,",
          "  CapturedInput AS input_2,",
          "  CapturedInput AS input_3",
          "FROM traces",
          "WHERE Attributes['metadata.channel'] = 'web'",
          "  AND (SpanCount > 3 OR TotalCost > 1)",
        ].join("\n"),
      );
    });
  });

  describe("when a condition already wrapped in parentheses is printed again", () => {
    it("keeps one pair of parentheses", () => {
      const wrapped: QueryParts = {
        conditions: [{ kind: "custom", text: "(SpanCount > 3 OR TotalCost > 1)" }],
        variables: [],
      };

      expect(printStatement(wrapped)).toBe(
        "SELECT TraceId\nFROM traces\nWHERE (SpanCount > 3 OR TotalCost > 1)",
      );
    });
  });
});
