/** @vitest-environment node */
import { describe, expect, it } from "vitest";

import {
  formatRowCost,
  rowSummaryTextOf,
  singleRunMetricsOf,
} from "../batch-evaluation-results.single-run-metrics.ts";

type Result = {
  evaluatorId: string;
  evaluatorName: string;
  status: string;
  score?: number | null;
  passed?: boolean | null;
  cost?: number | null;
};

const row = ({
  index,
  cost = null,
  duration = null,
  results = [],
}: {
  index: number;
  cost?: number | null;
  duration?: number | null;
  results?: Result[];
}) => ({ index, targets: { t1: { cost, duration, evaluatorResults: results } } });

const scored = (score: number, extra: Partial<Result> = {}): Result => ({
  evaluatorId: "judge",
  evaluatorName: "Judge",
  status: "processed",
  score,
  ...extra,
});

const values = (points: readonly { value: number }[]) => points.map((point) => point.value);

describe("singleRunMetricsOf", () => {
  /** @scenario "Each row carries a short summary of its input and output for its dots" */
  it("keeps each row's input column and formatted output for its dots", () => {
    const metrics = singleRunMetricsOf({
      targetId: "t1",
      rows: [
        {
          index: 0,
          datasetEntry: { context: "docs", input: "What is 2+2?" },
          targets: {
            t1: { cost: null, duration: null, output: { output: "4" }, evaluatorResults: [] },
          },
        },
        {
          index: 1,
          datasetEntry: { question: { text: "Capital?" } },
          targets: {
            t1: { cost: null, duration: null, output: { city: "Paris" }, evaluatorResults: [] },
          },
        },
      ],
    });

    expect(rowSummaryTextOf(metrics.rowSummaries.get(0))).toEqual({
      input: "What is 2+2?",
      output: "4",
    });
    const second = rowSummaryTextOf(metrics.rowSummaries.get(1));
    expect(second.input).toBe('{"text":"Capital?"}');
    expect(second.output).toContain('"city": "Paris"');
  });

  /** @scenario "Each evaluator's scores, the row costs and the row durations become distributions" */
  it("turns scores, row costs and durations into dots with their average", () => {
    const metrics = singleRunMetricsOf({
      targetId: "t1",
      rows: [
        row({ index: 0, cost: 0.01, duration: 100, results: [scored(0.2, { cost: 0.005 })] }),
        row({ index: 1, cost: 0.02, duration: 300, results: [scored(0.6)] }),
        row({ index: 2, cost: 0.03, duration: 200, results: [scored(1)] }),
      ],
    });

    const [judge] = metrics.evaluators;
    expect(judge?.kind).toBe("score");
    expect(values(judge?.points ?? [])).toEqual([0.2, 0.6, 1]);
    expect(judge?.average).toBeCloseTo(0.6);
    expect(judge?.domain).toEqual([0, 1]);
    expect(values(metrics.cost?.points ?? [])).toEqual([0.015, 0.02, 0.03]);
    expect(values(metrics.duration?.points ?? [])).toEqual([100, 300, 200]);
    expect(metrics.duration?.domain).toEqual([0, 300]);
  });

  /** @scenario "An evaluator without scores plots passes as 1 and fails as 0" */
  it("plots passes as 1 and fails as 0 when the evaluator gives no score", () => {
    const check = (passed: boolean): Result => ({
      evaluatorId: "check",
      evaluatorName: "Check",
      status: "processed",
      passed,
    });
    const metrics = singleRunMetricsOf({
      targetId: "t1",
      rows: [
        row({ index: 0, results: [check(true)] }),
        row({ index: 1, results: [check(true)] }),
        row({ index: 2, results: [check(false)] }),
      ],
    });

    const [only] = metrics.evaluators;
    expect(only?.kind).toBe("passRate");
    expect(values(only?.points ?? [])).toEqual([1, 1, 0]);
    expect(only?.average).toBeCloseTo(2 / 3);
    expect(metrics.cost).toBeNull();
    expect(metrics.duration).toBeNull();
  });

  /** @scenario "Errored and skipped results, and comparison verdicts, are left out" */
  it("leaves out errored and skipped results and comparison evaluators", () => {
    const metrics = singleRunMetricsOf({
      targetId: "t1",
      excludeEvaluatorIds: new Set(["versus"]),
      rows: [
        row({ index: 0, results: [scored(0.5), scored(0.9, { evaluatorId: "versus" })] }),
        row({ index: 1, results: [scored(0, { status: "error" })] }),
        row({ index: 2, results: [scored(0, { status: "skipped" })] }),
      ],
    });

    expect(metrics.evaluators.map((metric) => metric.id)).toEqual(["judge"]);
    expect(values(metrics.evaluators[0]?.points ?? [])).toEqual([0.5]);
  });

  /** @scenario "Scores outside 0 to 1 get an axis from their lowest to their highest" */
  it("runs the axis from the lowest to the highest score outside 0 to 1", () => {
    const metrics = singleRunMetricsOf({
      targetId: "t1",
      rows: [
        row({ index: 0, results: [scored(-2.5)] }),
        row({ index: 1, results: [scored(1)] }),
        row({ index: 2, results: [scored(6.9)] }),
      ],
    });

    expect(metrics.evaluators[0]?.domain).toEqual([-2.5, 6.9]);
  });
});

describe("formatRowCost", () => {
  /** @scenario "Cost stops at its first significant digit below a dollar" */
  it("stops at the first significant digit below a dollar and keeps cents above it", () => {
    expect(formatRowCost(0.002322)).toBe("$0.002");
    expect(formatRowCost(0.00031)).toBe("$0.0003");
    expect(formatRowCost(0.0372)).toBe("$0.04");
    expect(formatRowCost(0.0999)).toBe("$0.1");
    expect(formatRowCost(0.949)).toBe("$0.9");
    expect(formatRowCost(0.96)).toBe("$1.00");
    expect(formatRowCost(1.5)).toBe("$1.50");
    expect(formatRowCost(10)).toBe("$10.00");
    expect(formatRowCost(123.456)).toBe("$123.46");
    expect(formatRowCost(-0.5)).toBe("-$0.5");
    expect(formatRowCost(0)).toBe("$0");
    expect(formatRowCost(Number.NaN)).toBe("-");
  });
});
