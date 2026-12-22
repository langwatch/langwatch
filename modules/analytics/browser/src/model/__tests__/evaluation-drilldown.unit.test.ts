/** @see modules/analytics/specs/evaluation-charts-match-results.feature */
import { describe, expect, it } from "vitest";

import { traceExplorerQuery } from "../evaluation-drilldown.ts";

const paramsOf = (query: string) => Object.fromEntries(new URLSearchParams(query));

describe("given a click on an evaluator card's chart", () => {
  describe("when the card draws labels", () => {
    /** @scenario "A click on an evaluator card opens the traces it counted" */
    it("narrows to the clicked label, for an SDK evaluator as for the category one", () => {
      expect(
        paramsOf(
          traceExplorerQuery({ evaluatorId: "sdk_tone", groupKey: "positive", chart: "label" }),
        ),
      ).toEqual({
        "evaluation_run.sdk_tone": "processed",
        "evaluation_label.sdk_tone": "positive",
      });
    });
  });

  describe("when the card draws verdicts", () => {
    /** @scenario "A click on an evaluator card opens the traces it counted" */
    it("narrows to the clicked verdict, not a label", () => {
      expect(
        paramsOf(
          traceExplorerQuery({ evaluatorId: "guard", groupKey: "failed", chart: "verdict" }),
        ),
      ).toEqual({ "evaluation_run.guard": "processed", "evaluation_passed.guard": "0" });
    });
  });

  describe("when the card draws scores", () => {
    /** @scenario "A click on an evaluator card opens the traces it counted" */
    it("opens every processed result in the clicked range", () => {
      expect(
        paramsOf(
          traceExplorerQuery({
            evaluatorId: "faith",
            chart: "score",
            startDate: "2026-12-01",
            endDate: "2026-12-02",
          }),
        ),
      ).toEqual({
        "evaluation_run.faith": "processed",
        startDate: "2026-12-01",
        endDate: "2026-12-02",
      });
    });
  });

  describe("when the clicked verdict bucket holds a result state", () => {
    /** @scenario "A click on a result state bucket opens the traces in that state" */
    it.each([
      ["error", "error"],
      ["skipped", "skipped"],
      ["processing", "scheduled,in_progress"],
    ])("opens the %s bucket as results in state %s, with no verdict filter", (groupKey, states) => {
      expect(
        paramsOf(traceExplorerQuery({ evaluatorId: "guard", groupKey, chart: "verdict" })),
      ).toEqual({ "evaluation_run.guard": states });
    });
  });

  describe("when the clicked label bucket is No label", () => {
    /** @scenario "A click on the No label bucket opens the evaluator's processed results" */
    it("opens every processed result rather than the literal label unknown", () => {
      expect(
        paramsOf(traceExplorerQuery({ evaluatorId: "tone", groupKey: "unknown", chart: "label" })),
      ).toEqual({ "evaluation_run.tone": "processed" });
    });
  });
});
