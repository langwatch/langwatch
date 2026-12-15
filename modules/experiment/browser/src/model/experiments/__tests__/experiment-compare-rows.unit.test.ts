/** @see modules/experiment/specs/experiment-compare-page.feature */
import { describe, expect, it } from "vitest";

import { compareRowsOf } from "../experiment-compare-rows.ts";
import { columnOf, runOf, type EvaluatorSpec } from "./compare-fixtures.ts";

const withScorers = (id: string, evaluators: Record<string, EvaluatorSpec>) =>
  columnOf({ id, run: runOf({ evaluators }) });

describe("compareRowsOf", () => {
  it("leads with the first pass rate every column reports, by name", () => {
    const rows = compareRowsOf([
      withScorers("a", { z: { name: "zeta", passed: 0.9 }, c: { name: "correct", passed: 0.8 } }),
      withScorers("b", { z: { name: "zeta", passed: 0.7 }, c: { name: "correct", passed: 0.6 } }),
    ]);
    expect(rows.primary?.metric.label).toBe("correct");
    expect(rows.primary?.verdict?.status).toBe("best");
    expect(rows.others.map((row) => row.metric.label)).toContain("zeta");
  });

  /** @scenario Scorers some experiments lack are listed, not compared */
  it("lists a scorer only one reports with a dash and no verdict", () => {
    const rows = compareRowsOf([
      withScorers("a", {
        c: { name: "correct", passed: 0.9 },
        f: { name: "faithfulness", passed: 0.5 },
      }),
      withScorers("b", { c: { name: "correct", passed: 0.8 } }),
    ]);
    const lonely = rows.others.find((row) => row.metric.label === "faithfulness");
    expect(lonely?.values).toEqual({ a: 50, b: undefined });
    expect(lonely?.verdict).toBeUndefined();
    expect(rows.uneven).toEqual(["faithfulness"]);
  });

  /** @scenario Experiments with no scorer in common have no primary row */
  it("has no primary row when no scorer is shared", () => {
    const rows = compareRowsOf([
      withScorers("a", { c: { name: "correct", passed: 0.9 } }),
      withScorers("b", { f: { name: "faithfulness", passed: 0.8 } }),
    ]);
    expect(rows.primary).toBeUndefined();
    expect(rows.others).toHaveLength(2);
  });

  /** @scenario A score that is not a pass rate is never ranked */
  it("gives a shared average score no verdict", () => {
    const rows = compareRowsOf([
      withScorers("a", { s: { name: "similarity", score: 0.9 } }),
      withScorers("b", { s: { name: "similarity", score: 0.5 } }),
    ]);
    expect(rows.primary?.metric.kind).toBe("score");
    expect(rows.primary?.verdict).toBeUndefined();
  });
});
