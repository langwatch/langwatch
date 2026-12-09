/**
 * ADR-228: a span's scenario run mark rides up to its trace, where a run key's read finds it.
 * Spec: modules/trace/specs/scenario-run-own-trace-content.feature
 */
import {
  SCENARIO_RUN_MARK_ATTRIBUTE,
  extractTraceSpanAttributes,
  type NormalizedSpan,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

function spanWith(spanAttributes: NormalizedSpan["spanAttributes"]): NormalizedSpan {
  return { spanAttributes, resourceAttributes: {} } as NormalizedSpan;
}

describe("extractTraceSpanAttributes and the scenario run mark", () => {
  describe("when a stored span carries a run's mark", () => {
    /** @scenario "A span a scenario run's own key sends carries that run's mark" */
    it("hoists it to the trace", () => {
      const result = extractTraceSpanAttributes(
        spanWith({ [SCENARIO_RUN_MARK_ATTRIBUTE]: "scenariorun_1" }),
      );

      expect(result[SCENARIO_RUN_MARK_ATTRIBUTE]).toBe("scenariorun_1");
    });
  });

  describe("when a span carries only the scenario.run_id its sender wrote", () => {
    it("hoists scenario.run_id and no mark", () => {
      const result = extractTraceSpanAttributes(spanWith({ "scenario.run_id": "scenariorun_1" }));

      expect(result["scenario.run_id"]).toBe("scenariorun_1");
      expect(result).not.toHaveProperty(SCENARIO_RUN_MARK_ATTRIBUTE);
    });
  });
});
