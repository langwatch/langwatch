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
});
