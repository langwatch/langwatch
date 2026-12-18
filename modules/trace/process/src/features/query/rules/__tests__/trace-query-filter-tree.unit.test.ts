/**
 * Two filters compared as the in-memory matcher reads them.
 * @see modules/trace/specs/trace-filter-statement-migration.feature
 */
import { describe, expect, it } from "vitest";

import { sameTraceFilterTree } from "../trace-query-filter-tree.rules.ts";

describe("given two filters compared as canonical trees", () => {
  describe("when they differ only in quoting, outer parentheses or order", () => {
    /** @scenario "Filters that differ only in quoting, outer parentheses or order are the same tree" */
    it.each([
      ["traceName:checkout AND cost:>1", `(cost:>1 AND traceName:"checkout")`],
      ["NOT traceName:checkout", `NOT (traceName:"checkout")`],
      ["model:a OR model:b OR model:c", `(model:"c" OR (model:"b" OR model:"a"))`],
      ["topic:t AND (cost:>1 AND spans:>2)", "topic:t AND cost:>1 AND spans:>2"],
    ])("reads %s and %s as one tree", (left, right) => {
      expect(sameTraceFilterTree({ left, right })).toBe(true);
    });
  });

  describe("when an evaluator group sits in parentheses beside other conditions", () => {
    /** @scenario "An evaluator group in parentheses beside other conditions is the same tree as the flat chain" */
    it("reads it as the flat chain that binds the same group", () => {
      expect(
        sameTraceFilterTree({
          left: "evaluator:judge AND evaluatorVerdict:fail AND cost:>1",
          right: `(evaluator:"judge" AND evaluatorVerdict:fail) AND cost:>1`,
        }),
      ).toBe(true);
    });

    it("keeps apart a result bound to the group and one read on every evaluator", () => {
      expect(
        sameTraceFilterTree({
          left: "evaluator:judge AND evaluatorVerdict:fail AND evaluatorLabel:toxic",
          right:
            "(evaluator:judge AND evaluatorVerdict:fail) AND (evaluatorLabel:toxic OR cost:>1000000)",
        }),
      ).toBe(false);
    });
  });

  describe("when they differ in what they match", () => {
    /** @scenario "Filters that differ in a value, an operator, a negation or AND against OR are different trees" */
    it.each([
      ["traceName:checkout", "traceName:refund"],
      ["cost:>1", "cost:>=1"],
      ["traceName:checkout", "NOT traceName:checkout"],
      ["traceName:a AND cost:>1", "traceName:a OR cost:>1"],
      ["user:u1", "trace.attribute.langwatch.user_id:u1"],
      ["traceName:/check/", `traceName:"/check/"`],
    ])("reads %s and %s as different trees", (left, right) => {
      expect(sameTraceFilterTree({ left, right })).toBe(false);
    });
  });

  describe("when a filter does not parse", () => {
    /** @scenario "A filter that does not parse is never the same tree" */
    it("is never the same as anything, itself included", () => {
      expect(sameTraceFilterTree({ left: "traceName:(", right: "traceName:(" })).toBe(false);
    });
  });
});
