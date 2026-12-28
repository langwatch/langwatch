/**
 * The words What to evaluate shows for a statement, and the printer that writes edits back.
 * @see modules/monitor/specs/online-evaluation-editor-what-to-evaluate.feature
 * @see modules/monitor/specs/monitor-dependent-evaluations.feature
 */
import { describe, expect, it } from "vitest";

import {
  conditionLabel,
  parseConditionWords,
  describeConditionProblem,
  detectProblemInput,
  expressionOf,
  printCondition,
  printStatement,
  printsBack,
  VARIABLE_SOURCES,
  withoutVariable,
  withVariable,
  type ConditionWords,
  type QueryParts,
} from "../online-evaluation-query-words.ts";

describe("given a Tool called condition with no tool named", () => {
  /** @scenario "A Tool called condition with no tool named names the value" */
  it("says to name the tool, beside the value", () => {
    const words: ConditionWords = { field: "tool", op: "=", value: " " };

    expect(describeConditionProblem(words)).toBe("Name the tool.");
    expect(detectProblemInput(words)).toBe("value");
  });
});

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
    {
      words: { field: "tool", op: "=", value: "issue_refund" },
      text: "TraceId IN (SELECT TraceId FROM spans WHERE SpanAttributes['langwatch.span.type'] = 'tool' AND SpanName = 'issue_refund')",
      label: "Tool called = issue_refund",
    },
    {
      words: { field: "conversation_ended", op: "yes", value: "" },
      text: "TraceId IN (SELECT TraceId FROM spans WHERE SpanAttributes['langwatch.conversation.ended'] = 'true')",
      label: "Conversation ended",
    },
    {
      words: { field: "evaluation", key: "monitor_task", op: "=", value: "unresolved" },
      text: "TraceId IN (SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_task' AND Label = 'unresolved')",
      label: "monitor_task is unresolved",
    },
    {
      words: { field: "evaluation", key: "monitor_task", op: "passed", value: "" },
      text: "TraceId IN (SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_task' AND Passed = 1)",
      label: "monitor_task passed",
    },
  ];

  describe("when each is read as words and printed back", () => {
    /** @scenario "Each vocabulary condition reads as plain words and prints back to the same condition" */
    it("reads as its field, operator and value, and prints back to the same condition", () => {
      for (const { words, text, label } of cases) {
        const printed = printCondition(words);
        expect(printed.text).toBe(text);
        expect(parseConditionWords(printed)).toEqual(words);
        expect(conditionLabel(printed)).toBe(label);
      }
    });
  });

  describe("when an evaluation condition names its answer before the evaluation", () => {
    /** @scenario "A condition on another evaluation reads in either predicate order" */
    it("reads as the same evaluation and answer, so the editor knows what it runs after", () => {
      const label = parseConditionWords({
        kind: "custom",
        text: "TraceId IN (SELECT TraceId FROM evaluations WHERE Label = 'unresolved' AND EvaluatorId = 'monitor_task')",
      });
      const verdict = parseConditionWords({
        kind: "custom",
        text: "TraceId IN (SELECT TraceId FROM evaluations WHERE Passed = 0 AND EvaluatorId = 'monitor_task')",
      });

      expect(label).toEqual({
        field: "evaluation",
        key: "monitor_task",
        op: "=",
        value: "unresolved",
      });
      expect(verdict).toEqual({
        field: "evaluation",
        key: "monitor_task",
        op: "failed",
        value: "",
      });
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
      expect(parseConditionWords({ kind: "custom", text: "SpanCount * 2 > 9" })).toBeUndefined();
    });
  });

  describe("when a condition uses an operator its field's form does not offer", () => {
    it("is not read as words, so its token names its kind and shows the SQL", () => {
      const cases = [
        { kind: "trace_field" as const, text: "TotalCost = 0", label: "Trace condition" },
        { kind: "trace_field" as const, text: "TraceName > 'a'", label: "Trace condition" },
        {
          kind: "attribute" as const,
          text: "Attributes['metadata.tier'] > 'b'",
          label: "Attribute condition",
        },
      ];

      for (const condition of cases) {
        expect(parseConditionWords(condition)).toBeUndefined();
        expect(conditionLabel(condition)).toBe(condition.label);
      }
    });
  });

  describe("when a string value holds an escape the printer would not write back", () => {
    it("is not read as words, so Done cannot change the literal", () => {
      expect(
        parseConditionWords({ kind: "trace_field", text: String.raw`TraceName = 'a\nb'` }),
      ).toBe(undefined);
      const quoted = { kind: "trace_field" as const, text: String.raw`TraceName = 'it\'s'` };
      const words = parseConditionWords(quoted);
      expect(words?.value).toBe("it's");
      expect(words && printCondition(words).text).toBe(quoted.text);
    });
  });

  describe("when a span condition's fixed literal differs only in case", () => {
    it("is not read as words, so Done cannot rewrite 'TRUE' as 'true'", () => {
      const spans = "TraceId IN (SELECT TraceId FROM spans WHERE ";
      for (const text of [
        `${spans}SpanAttributes['langwatch.conversation.ended'] = 'TRUE')`,
        `${spans}SpanAttributes['LangWatch.Conversation.Ended'] = 'true')`,
        `${spans}SpanAttributes['langwatch.span.type'] = 'TOOL' AND SpanName = 'refund')`,
      ]) {
        expect(parseConditionWords({ kind: "span", text })).toBe(undefined);
      }
      expect(
        parseConditionWords({
          kind: "span",
          text: `${spans.toLowerCase()}SpanAttributes['langwatch.conversation.ended'] = 'true')`,
        })?.field,
      ).toBe("conversation_ended");
    });
  });

  describe("when a value is one the field's form would refuse on Done", () => {
    it("is not read as words, so the token shows the SQL instead of a form", () => {
      for (const text of [
        "TraceName = ''",
        "TotalCost > -1",
        "TraceName = 'first line\nsecond line'",
      ]) {
        expect(parseConditionWords({ kind: "trace_field", text })).toBeUndefined();
      }
    });
  });

  describe("when a string value has spaces at its ends", () => {
    it("keeps them, so printing gives back the same condition", () => {
      for (const text of [
        "TraceName = ' worker '",
        "Attributes['metadata.channel'] = ' web'",
        "positionCaseInsensitive(CapturedInput, 'refund ') > 0",
      ]) {
        const words = parseConditionWords({ kind: "trace_field", text });
        expect(words && printCondition(words).text).toBe(text);
      }
    });
  });

  describe("when a metadata key holds characters the form does not write", () => {
    it("is not read as words, so Done cannot change the key", () => {
      const text = "Attributes['metadata. channel '] = 'web'";
      expect(parseConditionWords({ kind: "attribute", text })).toBeUndefined();
    });
  });

  describe("when the field no longer takes a metadata key", () => {
    it("does not check the key it left behind", () => {
      expect(
        describeConditionProblem({ field: "model", op: "=", value: "gpt-5-mini", key: "bad key" }),
      ).toBeUndefined();
    });
  });

  describe("when the words are incomplete", () => {
    it("says what is missing before printing", () => {
      expect(describeConditionProblem({ field: "metadata", op: "=", value: "web", key: "" })).toBe(
        "Name the metadata key.",
      );
      expect(describeConditionProblem({ field: "cost", op: ">", value: "lots" })).toBe(
        "Write a number.",
      );
      expect(describeConditionProblem({ field: "model", op: "=", value: " " })).toBe(
        "Write a value.",
      );
    });

    it("names the input each problem is about", () => {
      const noKey = { field: "metadata" as const, op: "=", value: "web", key: "" };
      const noValue = { field: "metadata" as const, op: "=", value: "", key: "channel" };
      const complete = { field: "metadata" as const, op: "=", value: "web", key: "channel" };

      expect(detectProblemInput(noKey)).toBe("key");
      expect(detectProblemInput(noValue)).toBe("value");
      expect(detectProblemInput(complete)).toBeUndefined();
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
      expect(parseConditionWords(printed)).toEqual(words);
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

describe("given a statement describe accepted", () => {
  const parts: QueryParts = {
    conditions: [{ kind: "trace_field", text: "TotalCost > 1" }],
    variables: [{ name: "input", expression: "CapturedInput" }],
  };

  describe("when it says only what its parts print", () => {
    it("prints back, whatever its spacing, letter case or trailing semicolon", () => {
      expect(
        printsBack({
          statement: "select TraceId,CapturedInput as input from traces where TotalCost > 1;",
          parts,
        }),
      ).toBe(true);
    });
  });

  describe("when a condition holds OR, quoted or not, written without the parentheses the printer adds", () => {
    it("prints back, since the parentheses keep the same meaning", () => {
      const quoted: QueryParts = {
        conditions: [{ kind: "trace_field", text: "TraceName = 'OR'" }],
        variables: [],
      };
      const either: QueryParts = {
        conditions: [{ kind: "custom", text: "TotalCost > 1 OR SpanCount > 3" }],
        variables: [],
      };

      expect(printStatement(quoted)).toBe("SELECT TraceId\nFROM traces\nWHERE TraceName = 'OR'");
      expect(
        printsBack({
          statement: "SELECT TraceId FROM traces WHERE TraceName = 'OR'",
          parts: quoted,
        }),
      ).toBe(true);
      expect(
        printsBack({
          statement: "SELECT TraceId FROM traces WHERE TotalCost > 1 OR SpanCount > 3",
          parts: either,
        }),
      ).toBe(true);
    });
  });

  describe("when an OR follows a quoted identifier holding an apostrophe", () => {
    it("still wraps the condition, so ANDing keeps its meaning", () => {
      const parts: QueryParts = {
        conditions: [
          { kind: "custom", text: "`it's` = 1 OR TraceName = 'x'" },
          { kind: "trace_field", text: "TotalCost > 1" },
        ],
        variables: [],
      };

      expect(printStatement(parts)).toBe(
        "SELECT TraceId\nFROM traces\nWHERE (`it's` = 1 OR TraceName = 'x')\n  AND TotalCost > 1",
      );
    });
  });

  describe("when an OR condition opens and closes on parentheses held in quoted identifiers", () => {
    it("still wraps the condition, since those parentheses do not enclose it", () => {
      const text = [
        "(TraceId IN (SELECT TraceId AS `(` FROM spans))",
        "OR TraceId IN (SELECT TraceId AS `)` FROM spans)",
      ].join(" ");
      const parts: QueryParts = {
        conditions: [
          { kind: "custom", text },
          { kind: "trace_field", text: "TotalCost > 1" },
        ],
        variables: [],
      };

      expect(printStatement(parts)).toBe(
        `SELECT TraceId\nFROM traces\nWHERE (${text})\n  AND TotalCost > 1`,
      );
    });
  });

  describe("when an OR condition opens and closes on parentheses held in comments", () => {
    it("still wraps the condition, since those parentheses do not enclose it", () => {
      const text = "(TotalCost > 1 /*(*/) OR (TotalDurationMs > 1 /*)*/)";
      const parts: QueryParts = {
        conditions: [
          { kind: "custom", text },
          { kind: "trace_field", text: "TotalDurationMs < 1000" },
        ],
        variables: [],
      };

      expect(printStatement(parts)).toBe(
        `SELECT TraceId\nFROM traces\nWHERE (${text})\n  AND TotalDurationMs < 1000`,
      );
    });
  });

  describe("when an OR condition ends in a line comment", () => {
    it("closes the parentheses on the next line, outside the comment", () => {
      const text = "TotalCost > 1 OR SpanCount > 3 -- the busy ones";
      const parts: QueryParts = {
        conditions: [
          { kind: "custom", text },
          { kind: "trace_field", text: "TotalDurationMs < 1000" },
        ],
        variables: [],
      };

      expect(printStatement(parts)).toBe(
        `SELECT TraceId\nFROM traces\nWHERE (${text}\n)\n  AND TotalDurationMs < 1000`,
      );
    });
  });

  describe("when it holds a clause, comment or selection the parts leave out", () => {
    it("does not print back, so an edit in words would not drop it", () => {
      const base = "SELECT TraceId, CapturedInput AS input FROM traces WHERE TotalCost > 1";
      for (const statement of [
        `${base} ORDER BY TotalCost`,
        `${base} GROUP BY TraceId HAVING count() > 1`,
        `${base} -- the expensive ones`,
        "SELECT TraceId, TraceName, CapturedInput AS input FROM traces WHERE TotalCost > 1",
      ]) {
        expect(printsBack({ statement, parts })).toBe(false);
      }
    });
  });
});

describe("given the variable menu", () => {
  describe("when its sources are listed", () => {
    it("offers the trace-level sources and tool_names wherever the editor is on", () => {
      const sources = [
        "CapturedInput",
        "CapturedOutput",
        "llm_readable_trace(TraceId, 8000)",
        "tool_names(TraceId)",
      ];

      expect(VARIABLE_SOURCES.map((source) => source.expression)).toEqual(sources);
    });
  });
});

describe("given a selection aliased without AS", () => {
  describe("when its expression is read for reprinting", () => {
    it("drops the implicit alias as it drops an AS one", () => {
      expect(expressionOf({ text: "CapturedInput input", name: "input" })).toBe("CapturedInput");
      expect(expressionOf({ text: "CapturedInput AS input", name: "input" })).toBe("CapturedInput");
      expect(expressionOf({ text: "llm_readable_trace(TraceId, 8000) trace", name: "trace" })).toBe(
        "llm_readable_trace(TraceId, 8000)",
      );
      expect(expressionOf({ text: "CapturedInput AS `a(b`", name: "a(b" })).toBe("CapturedInput");
    });
  });
});

describe("given two variables under the same name", () => {
  const parts: QueryParts = {
    conditions: [],
    variables: [
      { name: "input", expression: "CapturedInput" },
      { name: "input", expression: "CapturedOutput" },
    ],
  };

  describe("when one of them is removed", () => {
    it("removes only that one", () => {
      expect(withoutVariable({ parts, index: 0 }).variables).toEqual([
        { name: "input", expression: "CapturedOutput" },
      ]);
    });
  });
});

describe("given a custom condition written as SQL", () => {
  const sql = "TotalCost > 0.01 OR TraceName = 'checkout'";

  /** @scenario "A custom condition prints as written and reads back as custom" */
  it("prints the SQL as a custom condition, and a statement wraps it in parentheses", () => {
    const condition = printCondition({ field: "custom", op: "sql", value: `  ${sql} ` });

    expect(condition).toEqual({ kind: "custom", text: sql });
    expect(conditionLabel(condition)).toBe("Custom condition");
    expect(printStatement({ conditions: [condition], variables: [] })).toBe(
      `SELECT TraceId\nFROM traces\nWHERE (${sql})`,
    );
  });

  it("asks for the SQL when there is none", () => {
    expect(describeConditionProblem({ field: "custom", op: "sql", value: " " })).toBe(
      "Write the condition in SQL.",
    );
  });
});
