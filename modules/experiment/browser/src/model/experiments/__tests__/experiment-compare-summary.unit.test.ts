/** @see modules/experiment/specs/experiment-compare-page.feature */
import { describe, expect, it } from "vitest";

import { compareRowsOf } from "../experiment-compare-rows.ts";
import { compareSummaryOf } from "../experiment-compare-summary.ts";
import { columnOf, rated, runOf } from "./compare-fixtures.ts";

const summaryOf = (ready: ReturnType<typeof rated>[]) =>
  compareSummaryOf({ ready, rows: compareRowsOf(ready) });

describe("compareSummaryOf", () => {
  it("names the best one with its pass rate", () => {
    const summary = summaryOf([rated({ id: "a", rate: 90 }), rated({ id: "b", rate: 70 })]);
    expect(summary.tone).toBe("best");
    expect(summary.title).toBe("Experiment a leads on correct pass rate, 90.0%");
  });

  it("says no clear winner for a gap inside the noise", () => {
    const summary = summaryOf([rated({ id: "a", rate: 80 }), rated({ id: "b", rate: 79 })]);
    expect(summary.tone).toBe("tie");
    expect(summary.title).toContain("No clear winner");
  });

  it("gives the reasons when the datasets differ", () => {
    const summary = summaryOf([
      rated({ id: "a", rate: 90, dataset: { key: "x", name: "Tickets" } }),
      rated({ id: "b", rate: 70, dataset: { key: "y", name: "Refunds" } }),
    ]);
    expect(summary.tone).toBe("blocked");
    expect(summary.reasons[0]).toContain("Different datasets: Tickets, Refunds");
  });

  it("says plainly that scorers in common are missing", () => {
    const summary = summaryOf([
      columnOf({ id: "a", run: runOf({ evaluators: { c: { name: "correct", passed: 0.9 } } }) }),
      columnOf({ id: "b", run: runOf({ evaluators: { f: { name: "faithful", passed: 0.9 } } }) }),
    ]);
    expect(summary.title).toContain("No scorer in common");
  });

  it("asks for a second experiment when only one is ready", () => {
    expect(summaryOf([rated({ id: "a", rate: 90 })]).title).toBe("Nothing to compare yet");
  });
});
