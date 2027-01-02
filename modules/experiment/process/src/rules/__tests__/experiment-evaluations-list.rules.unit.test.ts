/** @see modules/experiment/specs/experiment-list-page.feature */
import { describe, expect, it } from "vitest";

import {
  experimentListKindOf,
  experimentListRunStatusOf,
  leadingEvaluationsOf,
  matchesExperimentListSearch,
  RUN_STATUS_RUNNING_WINDOW_MS,
} from "../experiment-evaluations-list.rules.ts";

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

describe("how the list names an experiment's kind", () => {
  it("uses a known task label first, then the type label", () => {
    expect(
      experimentListKindOf({
        type: "EVALUATIONS_V3",
        workbenchState: { task: "llm_app" },
      }),
    ).toBe("LLM app experiment");
    expect(
      experimentListKindOf({
        type: "EVALUATIONS_V3",
        workbenchState: { task: "unknown_task" },
      }),
    ).toBe("Workbench");
    expect(experimentListKindOf({ type: "BATCH_EVALUATION_V2", workbenchState: null })).toBe("SDK");
  });

  it("matches search text against name, slug and kind label, ignoring case", () => {
    const experiment = {
      name: "Support triage",
      slug: "triage-v2",
      type: "BATCH_EVALUATION" as const,
      workbenchState: null,
    };
    expect(matchesExperimentListSearch(experiment, " support ")).toBe(true);
    expect(matchesExperimentListSearch(experiment, "TRIAGE-V2")).toBe(true);
    expect(matchesExperimentListSearch(experiment, "batch")).toBe(true);
    expect(matchesExperimentListSearch(experiment, "missing")).toBe(false);
  });
});

describe("the latest run's state as the server lists it", () => {
  const summary = (timestamps: {
    createdAt: number;
    updatedAt: number;
    finishedAt?: number | null;
    stoppedAt?: number | null;
  }) => ({ runsCount: 1, latestRun: { timestamps } });

  it("reads finished, stopped, running and none as the browser does", () => {
    const nowMs = 100_000;
    expect(
      experimentListRunStatusOf({
        summary: summary({ createdAt: 1, updatedAt: 2, finishedAt: 3 }),
        nowMs,
      }),
    ).toBe("completed");
    expect(
      experimentListRunStatusOf({
        summary: summary({ createdAt: 1, updatedAt: 2, stoppedAt: 3 }),
        nowMs,
      }),
    ).toBe("stopped");
    expect(
      experimentListRunStatusOf({
        summary: summary({ createdAt: 1, updatedAt: nowMs - 1 }),
        nowMs,
      }),
    ).toBe("running");
    expect(
      experimentListRunStatusOf({
        summary: summary({ createdAt: 1, updatedAt: nowMs - RUN_STATUS_RUNNING_WINDOW_MS }),
        nowMs,
      }),
    ).toBe("stopped");
    expect(experimentListRunStatusOf({ summary: undefined, nowMs })).toBe("none");
  });
});
