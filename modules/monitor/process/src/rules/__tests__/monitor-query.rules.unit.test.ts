/**
 * @vitest-environment node
 * An end rule's condition read against its description: one condition, never a statement tail.
 * A statement reading content the project hides, and what the refusal shows on the page.
 * @see modules/monitor/specs/monitor-query.feature
 */
import type { LangWatchQLStatementDescription } from "@langwatch/analytics-contract";
import { explainHandledError } from "@langwatch/handled-error/presentation";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import { MonitorQueryInvalidError } from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import { endConditionIssues, monitorStatementIssues } from "../monitor-query.rules.ts";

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

/** A refusal analytics gives for what the project lacks, as it words it. */
function refusedFor(missingGates: string[]): LangWatchQLStatementDescription {
  const message = 'The field "X" is not available to you. Remove it from the query.';
  return { valid: false, issues: [{ code: "GATED_COLUMN", message, missingGates }] };
}

function messageFor(field: "query" | "endRule", missingGates: string[]): string | undefined {
  const description = refusedFor(missingGates);
  return monitorStatementIssues({ field, level: "trace", description })[0]?.message;
}

const HIDDEN =
  "This query reads captured input and output, which this project's data privacy rules hide from " +
  "online evaluations. Ask a project admin to change the rule in Settings > Data privacy.";

describe("monitorStatementIssues", () => {
  describe("when the project's data privacy rules hide what the statement reads", () => {
    /** @scenario "A query reading content the project hides says who can change that" */
    it("says what is hidden, by what, and who can change it", () => {
      expect(messageFor("query", ["input", "output"])).toBe(HIDDEN);
      expect(messageFor("endRule", ["output"])).toContain("This condition reads captured output,");
    });
  });

  describe("when a permission is missing rather than content", () => {
    it("keeps the refusal as analytics words it", () => {
      expect(messageFor("query", ["cost:view"])).toContain("not available to you");
      expect(messageFor("query", ["input", "cost:view"])).toContain("not available to you");
    });
  });
});

describe("MonitorQueryInvalidError", () => {
  describe("when a page without the query on screen shows it", () => {
    /** @scenario "A page without the query on screen still says why a save was refused" */
    it("shows the reason in full", () => {
      const error = new MonitorQueryInvalidError([
        { field: "query", code: "GATED_COLUMN", message: HIDDEN },
        { field: "query", code: "GATED_COLUMN", message: "Another column is hidden too." },
      ]);
      const handled = readHandledError(error);

      expect(handled && explainHandledError(handled).description).toBe(HIDDEN);
    });
  });
});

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
