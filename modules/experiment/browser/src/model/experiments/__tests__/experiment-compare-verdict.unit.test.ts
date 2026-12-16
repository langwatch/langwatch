/** @see modules/experiment/specs/experiment-compare-page.feature */
import { describe, expect, it } from "vitest";

import { verdictOf } from "../experiment-compare-verdict.ts";
import { columnOf, rated, runOf } from "./compare-fixtures.ts";

const KEY = "passRate:correct";
const verdict = (columns: ReturnType<typeof rated>[]) => verdictOf({ columns, scoreKey: KEY });
const reasonsOf = (columns: ReturnType<typeof rated>[]) => {
  const result = verdict(columns);
  return result.status === "blocked" ? result.reasons.join(" ") : result.status;
};

describe("verdictOf", () => {
  /** @scenario A clear gap on the same data names the best one */
  it("names the 90% experiment best over the 70% one", () => {
    expect(verdict([rated({ id: "a", rate: 90 }), rated({ id: "b", rate: 70 })])).toEqual({
      status: "best",
      bestIds: ["a"],
    });
  });

  /** @scenario A gap inside the noise names nobody */
  it("reads no clear winner for 80% against 79%", () => {
    expect(verdict([rated({ id: "a", rate: 80 }), rated({ id: "b", rate: 79 })])).toEqual({
      status: "tie",
    });
  });

  /** @scenario Several experiments within the noise of the top share the lead */
  it("shares the lead between 90% and 89% over 60%", () => {
    const result = verdict([
      rated({ id: "a", rate: 90 }),
      rated({ id: "b", rate: 89 }),
      rated({ id: "c", rate: 60 }),
    ]);
    expect(result).toEqual({ status: "best", bestIds: ["a", "b"] });
  });

  /** @scenario Fewer than ten items cannot name a best one */
  it("blocks 100% against 0% on eight items", () => {
    const columns = [
      rated({ id: "a", rate: 100, items: 8 }),
      rated({ id: "b", rate: 0, items: 8 }),
    ];
    expect(reasonsOf(columns)).toContain("too few");
  });

  it("calls a clear gap on exactly ten items", () => {
    const columns = [
      rated({ id: "a", rate: 100, items: 10 }),
      rated({ id: "b", rate: 0, items: 10 }),
    ];
    expect(verdict(columns).status).toBe("best");
  });

  /** @scenario Different datasets cannot be compared */
  it("blocks different datasets and names both", () => {
    const columns = [
      rated({ id: "a", rate: 90, dataset: { key: "dataset:1", name: "Tickets" } }),
      rated({ id: "b", rate: 70, dataset: { key: "dataset:2", name: "Refunds" } }),
    ];
    const reason = reasonsOf(columns);
    expect(reason).toContain("Different datasets");
    expect(reason).toContain("Tickets");
    expect(reason).toContain("Refunds");
  });

  /** @scenario A dataset nobody recorded cannot be confirmed as the same */
  it("blocks when one experiment recorded no dataset", () => {
    const columns = [rated({ id: "a", rate: 90 }), rated({ id: "b", rate: 70, dataset: {} })];
    expect(reasonsOf(columns)).toContain("not recorded for Experiment b");
  });

  /** @scenario Different item counts cannot be compared */
  it("blocks 100 against 120 items", () => {
    const columns = [
      rated({ id: "a", rate: 90, items: 100 }),
      rated({ id: "b", rate: 70, items: 120 }),
    ];
    expect(reasonsOf(columns)).toContain("Different item counts: 100, 120");
  });

  /** @scenario A pooled run is never ranked */
  it("blocks a two-target run beside a one-target run", () => {
    const pooled = columnOf({
      id: "a",
      run: runOf({ targets: 2, evaluators: { c: { name: "correct", passed: 0.9 } } }),
    });
    expect(reasonsOf([pooled, rated({ id: "b", rate: 60 })])).toContain("pooled");
  });

  it("blocks a run that repeated every item", () => {
    const repeated = columnOf({
      id: "a",
      run: runOf({ repeat: 3, evaluators: { c: { name: "correct", passed: 0.9 } } }),
    });
    expect(reasonsOf([repeated, rated({ id: "b", rate: 60 })])).toContain("pooled");
  });

  /** @scenario A run that did not complete every cell is never ranked */
  it("blocks a run that completed 90 of 100 cells", () => {
    const partial = columnOf({
      id: "a",
      run: runOf({ items: 100, progress: 90, evaluators: { c: { name: "correct", passed: 0.9 } } }),
    });
    expect(reasonsOf([partial, rated({ id: "b", rate: 60, items: 100 })])).toContain(
      "did not complete",
    );
  });

  it("needs two experiments", () => {
    expect(reasonsOf([rated({ id: "a", rate: 90 })])).toContain("at least two");
  });

  it("does not call a best one when a column lacks the scorer", () => {
    const other = columnOf({
      id: "b",
      run: runOf({ evaluators: { f: { name: "faithful", passed: 0.5 } } }),
    });
    expect(reasonsOf([rated({ id: "a", rate: 90 }), other])).toContain(
      "Not every experiment reports",
    );
  });

  /** @scenario Items that errored are not scored items */
  it("blocks ten cells of which eight errored: two scores are too few", () => {
    const thin = (id: string, rate: number) =>
      columnOf({
        id,
        run: runOf({ items: 10, evaluators: { c: { name: "correct", passed: rate, decided: 2 } } }),
      });
    const result = reasonsOf([thin("a", 1), thin("b", 0)]);
    expect(result).toContain("scored");
    expect(result).toContain("2 of 10");
  });

  /** @scenario A scorer with no decided count is never ranked */
  it("blocks a scorer the server did not count", () => {
    const uncounted = columnOf({
      id: "a",
      run: runOf({ evaluators: { c: { name: "correct", passed: 0.9, decided: null } } }),
    });
    expect(reasonsOf([uncounted, rated({ id: "b", rate: 60 })])).toContain("not counted");
  });

  /** @scenario The noise test runs over the scored items */
  it("reads 90% against 68% on 20 scored items of 200 as noise", () => {
    const sparse = (id: string, rate: number) =>
      columnOf({
        id,
        run: runOf({ evaluators: { c: { name: "correct", passed: rate, decided: 20 } } }),
      });
    expect(verdict([sparse("a", 0.9), sparse("b", 0.68)])).toEqual({ status: "tie" });
  });

  /** @scenario Every reason that applies is named */
  it("names both an unrecorded dataset and different ones, each on its own line", () => {
    const columns = [
      rated({ id: "a", rate: 90, dataset: { key: "dataset:1", name: "Tickets" } }),
      rated({ id: "b", rate: 70, dataset: { key: "dataset:2", name: "Refunds" } }),
      rated({ id: "c", rate: 60, dataset: {} }),
    ];
    const result = verdict(columns);
    expect(result.status).toBe("blocked");
    const reasons = result.status === "blocked" ? result.reasons : [];
    expect(reasons.some((reason) => reason.includes("not recorded for Experiment c"))).toBe(true);
    expect(reasons.some((reason) => reason.includes("Tickets, Refunds"))).toBe(true);
  });

  it("names a pooled run, different datasets and different sizes together", () => {
    const pooled = columnOf({
      id: "a",
      dataset: { key: "dataset:1", name: "Tickets" },
      run: runOf({ targets: 2, items: 100, evaluators: { c: { name: "correct", passed: 0.9 } } }),
    });
    const other = rated({
      id: "b",
      rate: 60,
      items: 120,
      dataset: { key: "dataset:2", name: "Refunds" },
    });
    const result = verdict([pooled, other]);
    const reasons = result.status === "blocked" ? result.reasons.join(" | ") : "";
    expect(reasons).toContain("pooled");
    expect(reasons).toContain("Refunds");
    expect(reasons).toContain("100, 120");
  });
});
