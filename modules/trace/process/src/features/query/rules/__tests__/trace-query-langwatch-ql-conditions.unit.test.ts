/**
 * A filter compiled into a trace statement's WHERE conditions, values written as literals.
 * @see modules/trace/specs/trace-filter-statement-migration.feature
 */
import type { LangWatchQLTraceConditions } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { compileConditions } from "../trace-query-langwatch-ql.rules.ts";

function conditionsOf(filter: string): readonly string[] {
  const result: LangWatchQLTraceConditions = compileConditions({ filter });
  if (result.kind !== "compiled") throw new Error(`"${filter}" compiled to ${result.kind}`);
  return result.conditions;
}

describe("given a filter compiled into statement conditions", () => {
  describe("when its top level is an AND chain", () => {
    /** @scenario "Each top-level conjunct of a filter becomes one statement condition" */
    it("writes one condition per conjunct with the values inlined", () => {
      expect(conditionsOf("cost:>0.5 AND traceName:checkout")).toEqual([
        "TotalCost > 0.5",
        "TraceName = 'checkout'",
      ]);
    });

    it("reads through outer parentheses", () => {
      expect(conditionsOf("((cost:>0.5 AND traceName:checkout))")).toHaveLength(2);
    });

    it("keeps an OR as one condition", () => {
      expect(conditionsOf("traceName:a OR traceName:b")).toEqual([
        "(TraceName = 'a' OR TraceName = 'b')",
      ]);
    });
  });

  describe("when it names an evaluator group", () => {
    /** @scenario "An evaluator group becomes one evaluations subquery" */
    it("writes the group as one membership in the evaluations view", () => {
      expect(conditionsOf("evaluator:judge AND evaluatorVerdict:fail AND cost:>1")).toEqual([
        "TraceId IN (SELECT TraceId FROM evaluations WHERE EvaluatorId = 'judge' AND Passed = 0)",
        "TotalCost > 1",
      ]);
    });

    it("writes a score and a label beside the evaluator", () => {
      expect(
        conditionsOf("evaluator:judge AND evaluatorScore:<0.5 AND evaluatorLabel:toxic"),
      ).toEqual([
        "TraceId IN (SELECT TraceId FROM evaluations WHERE EvaluatorId = 'judge' AND Score < 0.5 AND Label = 'toxic')",
      ]);
    });

    /** @scenario "An evaluator's results can be bounded by when they ran" */
    it("writes a run-time bound over the view's run time in epoch milliseconds", () => {
      expect(
        conditionsOf("evaluator:judge AND evaluatorLabel:Billing AND evaluatorRunAt:>=1000"),
      ).toEqual([
        "TraceId IN (SELECT TraceId FROM evaluations WHERE EvaluatorId = 'judge' AND toUnixTimestamp64Milli(ScheduledAt) >= 1000 AND Label = 'Billing')",
      ]);
    });

    /** @scenario "A lone evaluator becomes a membership in its results" */
    it("writes a lone evaluator as a membership in its results", () => {
      expect(conditionsOf("evaluator:judge")).toEqual([
        "TraceId IN (SELECT TraceId FROM evaluations WHERE EvaluatorId = 'judge')",
      ]);
    });

    /** @scenario "An excluded evaluator result is refused" */
    it("refuses an excluded result", () => {
      expect(
        compileConditions({ filter: "evaluator:judge AND NOT evaluatorVerdict:pass" }),
      ).toMatchObject({ kind: "refused", field: "evaluator" });
    });

    it("refuses a verdict that is not pass or fail", () => {
      expect(
        compileConditions({ filter: "evaluator:judge AND evaluatorVerdict:error" }),
      ).toMatchObject({ kind: "refused", field: "evaluator" });
    });
  });

  describe("when it names a field the trace view cannot answer", () => {
    /** @scenario "A field the trace view cannot answer is named as unsupported" */
    it("names the field", () => {
      expect(compileConditions({ filter: "spanName:plan" })).toMatchObject({
        kind: "unsupported",
        field: "spanName",
      });
    });
  });

  describe("when a value holds a quote", () => {
    /** @scenario "A value with a quote is written as an escaped literal" */
    it("escapes it in the literal", () => {
      expect(conditionsOf(`traceName:"it's"`)).toEqual(["TraceName = 'it\\'s'"]);
    });
  });

  describe("when the filter is empty or broken", () => {
    it("answers empty for blank text", () => {
      expect(compileConditions({ filter: "  " })).toEqual({ kind: "empty" });
    });

    it("refuses text that does not parse", () => {
      expect(compileConditions({ filter: "traceName:(" })).toMatchObject({ kind: "refused" });
    });
  });
});
