/**
 * @vitest-environment node
 * An end rule's condition read against its description: one condition, never a statement tail.
 * @see modules/monitor/specs/monitor-query.feature
 */
import type { LangWatchQLStatementDescription } from "@langwatch/analytics-contract";
import { describe, expect, it } from "vitest";

import { endConditionIssues } from "../monitor-query.rules.ts";

function describedAs(texts: string[]): LangWatchQLStatementDescription {
  return {
    valid: true,
    view: "traces",
    conditions: texts.map((text) => ({ text, expression: { kind: "other", text } })),
    selections: [{ text: "TraceId", alias: null, appFunction: null }],
    parameters: [],
    hasLimit: false,
  };
}

function codesFor(condition: string, texts: string[]): string[] {
  return endConditionIssues({ condition, description: describedAs(texts) }).map(
    (issue) => issue.code,
  );
}

describe("endConditionIssues", () => {
  describe("when the condition carries a GROUP BY after its WHERE", () => {
    /** @scenario "An end condition is one condition, not a statement tail" */
    it("refuses it as not a single condition", () => {
      expect(codesFor("1 = 1 GROUP BY TraceId", ["1 = 1"])).toEqual(["end_condition_not_single"]);
      expect(codesFor("(TraceId) GROUP BY (TraceId)", ["(TraceId)"])).toEqual([
        "end_condition_not_single",
      ]);
    });
  });

  describe("when the condition is an AND chain", () => {
    it("accepts it, parentheses and spacing included", () => {
      expect(
        codesFor("has(Models, 'x') AND TraceName = 'web'", [
          "has(Models, 'x')",
          "TraceName = 'web'",
        ]),
      ).toEqual([]);
      expect(codesFor(" ( a = 1 )  and b = 2 ", ["a = 1", "b = 2"])).toEqual([]);
    });
  });
});
