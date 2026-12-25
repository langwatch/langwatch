/** @see modules/experiment/specs/experiment-list-page.feature */
import { describe, expect, it } from "vitest";

import { leadingEvaluationsOf } from "../experiment-evaluations-list.rules.ts";

const run = ({
  createdAt,
  ended,
  evaluations,
}: {
  createdAt: number;
  ended: boolean;
  evaluations: Record<
    string,
    { name: string; averageScore: number | null; averagePassed?: number }
  >;
}) => ({
  timestamps: { createdAt, ...(ended ? { finishedAt: createdAt + 1 } : {}) },
  summary: { evaluations },
});

const exact = { name: "Exact match", averageScore: 0.4, averagePassed: 0.4 };
const helpful = { name: "Helpfulness", averageScore: 56.73 };

describe("the evaluator the list leads a row with", () => {
  /** @scenario The default metric does not depend on the order evaluators come in */
  it("is the same whatever order the server holds the evaluators in", () => {
    const one = run({ createdAt: 1, ended: true, evaluations: { a: helpful, b: exact } });
    const other = run({ createdAt: 1, ended: true, evaluations: { b: exact, a: helpful } });
    expect(leadingEvaluationsOf([one])).toEqual(leadingEvaluationsOf([other]));
    expect(leadingEvaluationsOf([one])[0]?.name).toBe("Exact match");
  });

  /** @scenario The default metric does not depend on the order evaluators come in */
  it("comes from the latest ended run, so a live run with some evaluators does not flip it", () => {
    const ended = run({ createdAt: 1, ended: true, evaluations: { h: helpful } });
    const live = run({ createdAt: 2, ended: false, evaluations: { e: exact } });
    expect(leadingEvaluationsOf([ended, live])[0]?.name).toBe("Helpfulness");
  });

  /** @scenario The default metric does not depend on the order evaluators come in */
  it("falls back to the latest run when none has ended, and to nothing without runs", () => {
    const live = run({ createdAt: 2, ended: false, evaluations: { e: exact } });
    expect(leadingEvaluationsOf([live])[0]?.name).toBe("Exact match");
    expect(leadingEvaluationsOf([])).toEqual([]);
  });
});
