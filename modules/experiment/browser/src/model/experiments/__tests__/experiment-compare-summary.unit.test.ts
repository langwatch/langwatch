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

  /** @scenario Without a scorer in common the notice still says why */
  it("names the columns that scored nothing and the other blockers when no scorer is shared", () => {
    const summary = summaryOf([
      columnOf({ id: "a", run: runOf({ evaluators: { c: { name: "correct", passed: 0.9 } } }) }),
      columnOf({ id: "b", run: runOf({ evaluators: {} }) }),
      rated({ id: "c", rate: 60, dataset: {} }),
    ]);
    expect(summary.title).toContain("No scorer in common");
    expect(summary.reasons).toContain("Nothing was scored for Experiment b.");
    expect(summary.reasons.some((reason) => reason.includes("not recorded for"))).toBe(true);
  });

  it("gives no reason beyond the title when nothing else stands in the way", () => {
    const summary = summaryOf([
      columnOf({ id: "a", run: runOf({ evaluators: { c: { name: "correct", passed: 0.9 } } }) }),
      columnOf({ id: "b", run: runOf({ evaluators: { f: { name: "faithful", passed: 0.9 } } }) }),
    ]);
    expect(summary.reasons.filter((reason) => reason.startsWith("Nothing was scored"))).toEqual([]);
  });

  /** @scenario When every runs read fails the notice says so */
  it("names the picks that could not be read instead of asking for more picks", () => {
    const failed = (id: string, state: "failed" | "setup-failed") => ({
      ...columnOf({ id }),
      state,
    });
    const summary = compareSummaryOf({
      ready: [],
      failed: [failed("a", "failed"), failed("b", "failed"), failed("c", "setup-failed")],
      rows: compareRowsOf([]),
    });
    expect(summary.tone).toBe("blocked");
    expect(summary.title).toBe("Could not load enough to compare");
    expect(summary.reasons).toEqual([
      "Could not load the runs of Experiment a and Experiment b.",
      "Could not load the setup of Experiment c.",
      "Retry in a failed column reads it again.",
    ]);
  });

  it("asks for a second experiment when only one is ready", () => {
    expect(summaryOf([rated({ id: "a", rate: 90 })]).title).toBe("Nothing to compare yet");
  });
});
