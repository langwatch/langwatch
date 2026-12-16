/** @see modules/experiment/specs/experiment-list-page.feature */
import type { ExperimentRun } from "@langwatch/experiment-contract";
import { describe, expect, it } from "vitest";

import { rowViewOf } from "../experiment-list-row-view.ts";
import type { ExperimentListRow } from "../experiment-list-row.ts";

const NOW = 5_000_000;

const targetOf = (id: string) => ({
  id,
  name: id,
  type: "prompt",
  promptId: null,
  promptVersion: null,
  agentId: null,
  agentLabel: null,
  agentVersion: null,
  evaluatorId: null,
  model: null,
  metadata: null,
});

const runOf = (n: number, passed: number): ExperimentRun => ({
  experimentId: "e",
  runId: `r${n}`,
  workflowVersion: null,
  targets: [targetOf("a"), targetOf("b")],
  timestamps: { createdAt: n * 1000, updatedAt: n * 1000, finishedAt: n * 1000 + 1 },
  summary: {
    datasetCost: 0.5,
    evaluations: { c: { name: "correct", averageScore: passed, averagePassed: passed } },
  },
});

const row = (overrides: Partial<ExperimentListRow> = {}): ExperimentListRow => ({
  id: "e",
  slug: "e",
  name: "E",
  type: "EVALUATIONS_V3",
  createdAt: new Date(0),
  archivedAt: null,
  projectId: "p",
  updatedAt: 0,
  workflowId: null,
  workbenchState: {},
  runsSummary: {
    count: 3,
    primaryMetric: { name: "correct", averageScore: 0.8, averagePassed: 0.8 },
    latestRun: { timestamps: { createdAt: 3000, updatedAt: 3000, finishedAt: 3001 } },
  },
  ...overrides,
});

const runs = [runOf(1, 0.6), runOf(2, 0.7), runOf(3, 0.8)];
const view = (overrides: Partial<Parameters<typeof rowViewOf>[0]> = {}) =>
  rowViewOf({
    experiment: row(),
    runs,
    chosenKey: undefined,
    loading: false,
    nowMs: NOW,
    ...overrides,
  });

describe("given a list that says running and runs that finished since", () => {
  /** @scenario A finished run replaces the partial numbers of a running one */
  it("reads Finished with the headline from the runs", () => {
    const listed = row({
      runsSummary: {
        count: 3,
        primaryMetric: { name: "correct", averageScore: 0.1, averagePassed: 0.1 },
        latestRun: { timestamps: { createdAt: 3000, updatedAt: 3000, finishedAt: null } },
      },
    });
    const result = view({ experiment: listed });
    expect(result.fresh).toBe(true);
    expect(result.status).toBe("completed");
    expect(result.headline?.value).toBe(80);
  });
});

describe("given a list row", () => {
  describe("when its runs have come and match the list", () => {
    it("completes the row: change, history, cost and targets", () => {
      const result = view();
      expect(result.headline?.value).toBe(80);
      expect(result.change).toMatchObject({ text: "10.0 pt better", against: 2 });
      expect(result.sparkline).toEqual([60, 70, 80]);
      expect(result.cost).toBe(0.5);
      expect(result.targets).toBe(2);
      expect(result.status).toBe("completed");
    });
  });

  describe("when its runs have not come, or are out of date", () => {
    it("draws from the list alone and waits for the runs", () => {
      const result = view({ runs: [], loading: true });
      expect(result.headline?.value).toBe(80);
      expect(result.change).toBeUndefined();
      expect(result.sparkline).toEqual([]);
      expect(result.metrics).toEqual([]);
      expect(result.state).toBe("loading");
    });

    it("ignores cached runs the list has moved past", () => {
      const result = view({ runs: runs.slice(0, 2) });
      expect(result.fresh).toBe(false);
      expect(result.change).toBeUndefined();
    });

    it("says no result when the runs failed and the list has none", () => {
      const result = view({
        runs: [],
        experiment: row({ runsSummary: { count: 3, primaryMetric: null, latestRun: {} } }),
      });
      expect(result.headline).toBeUndefined();
      expect(result.state).toBe("no-result");
    });
  });

  describe("when a run that was going has finished since the runs were cached", () => {
    const running = { ...runs[2]!, timestamps: { createdAt: 3000, updatedAt: 3500 } };
    const finishedInList = row({
      runsSummary: {
        count: 3,
        primaryMetric: { name: "correct", averageScore: 0.9, averagePassed: 0.9 },
        latestRun: { timestamps: { createdAt: 3000, updatedAt: 3600, finishedAt: 3600 } },
      },
    });

    /** @scenario A finished run replaces the partial numbers of a running one */
    it("takes the list's numbers, not the cached partial ones, and says Finished", () => {
      const result = view({ experiment: finishedInList, runs: [runs[0]!, runs[1]!, running] });
      expect(result.fresh).toBe(false);
      expect(result.status).toBe("completed");
      expect(result.headline?.value).toBe(90);
      expect(result.change).toBeUndefined();
    });

    /** @scenario A running run shows no change chip */
    it("shows no change chip while the latest run is still running", () => {
      const going = row({
        runsSummary: {
          count: 3,
          primaryMetric: { name: "correct", averageScore: 0.8, averagePassed: 0.8 },
          latestRun: { timestamps: { createdAt: 3000, updatedAt: NOW - 10 } },
        },
      });
      const live = { ...runs[2]!, timestamps: { createdAt: 3000, updatedAt: NOW - 10 } };
      const result = view({ experiment: going, runs: [runs[0]!, runs[1]!, live] });
      expect(result.fresh).toBe(true);
      expect(result.status).toBe("running");
      expect(result.change).toBeUndefined();
      expect(result.headline?.value).toBe(80);
    });
  });

  describe("when the row waits for its runs", () => {
    /** @scenario A row waiting for its runs shows a placeholder */
    it("is loading, not 'no result', before the first answer", () => {
      const bare = row({ runsSummary: { count: 3, primaryMetric: null, latestRun: {} } });
      expect(view({ experiment: bare, runs: [], loading: true }).state).toBe("loading");
    });
  });

  describe("when every evaluator reports categories only", () => {
    /** @scenario Categories-only evaluators say so */
    it("says there are no numeric results, not that there are no evaluators", () => {
      const categories = runs.map((entry) => ({
        ...entry,
        summary: { evaluations: { k: { name: "kind", averageScore: null } } },
      }));
      expect(view({ runs: categories }).state).toBe("no-numeric");
    });
  });

  describe("when the runs report no evaluator or the experiment never ran", () => {
    it("says so in its own words", () => {
      const bare = runs.map((entry) => ({ ...entry, summary: { evaluations: {} } }));
      const listOnly = row({
        runsSummary: { count: 3, latestRun: { timestamps: { createdAt: 3000, updatedAt: 3000 } } },
      });
      expect(view({ runs: bare, experiment: listOnly }).state).toBe("no-evaluators");
      expect(
        view({ runs: [], experiment: row({ runsSummary: { count: 0, latestRun: {} } }) }).state,
      ).toBe("no-runs");
    });
  });

  describe("when the latest run is going", () => {
    /** @scenario A running row says Running only */
    it("carries no cell count, as nothing refreshes it between start and finish", () => {
      const latest = {
        ...runs[2]!,
        timestamps: { createdAt: 3000, updatedAt: NOW - 10 },
        progress: 1024,
        total: 1600,
      };
      const going = row({
        runsSummary: {
          count: 3,
          primaryMetric: { name: "correct", averageScore: 0.8, averagePassed: 0.8 },
          latestRun: { timestamps: { createdAt: 3000, updatedAt: NOW - 10 } },
        },
      });
      const result = view({ experiment: going, runs: [runs[0]!, runs[1]!, latest] });
      expect(result.status).toBe("running");
      expect(result.progress).toBeUndefined();
    });

    /** @scenario A running row says Running only */
    it("still says how far a stopped run got", () => {
      const cut = {
        ...runs[2]!,
        timestamps: { createdAt: 3000, updatedAt: NOW - 10 * 60_000 },
        progress: 1024,
        total: 1600,
      };
      const stopped = row({
        runsSummary: {
          count: 3,
          latestRun: { timestamps: { createdAt: 3000, updatedAt: NOW - 10 * 60_000 } },
        },
      });
      const result = view({ experiment: stopped, runs: [runs[0]!, runs[1]!, cut] });
      expect(result.status).toBe("stopped");
      expect(result.progress).toEqual({ done: 1024, total: 1600 });
    });
  });
  describe("when the list was read long ago and the runs came later", () => {
    const stale = row({
      runsSummary: {
        count: 3,
        primaryMetric: { name: "correct", averageScore: 0.8, averagePassed: 0.8 },
        latestRun: { timestamps: { createdAt: 3000, updatedAt: 3000 } },
      },
    });
    const live = (updatedAt: number): ExperimentRun => ({
      ...runs[2]!,
      timestamps: { createdAt: 3000, updatedAt },
    });

    it("reads Running from the run's own newer touch, not the list's old one", () => {
      const result = view({ experiment: stale, runs: [runs[0]!, runs[1]!, live(NOW - 10)] });
      expect(result.status).toBe("running");
    });

    it("reads Stopped when neither the list nor the run was touched for five minutes", () => {
      const result = view({
        experiment: stale,
        runs: [runs[0]!, runs[1]!, live(NOW - 6 * 60_000)],
      });
      expect(result.status).toBe("stopped");
    });
  });
});

describe("given fetched runs that hold more than the list reports", () => {
  /** @scenario A row counts the runs it has fetched once they are newer than the list */
  it("counts the fetched runs and dates the newest one", () => {
    const four = [...runs, runOf(4, 0.9)];
    const result = view({ runs: four });
    expect(result.fresh).toBe(true);
    expect([result.runCount, result.lastStartedAt]).toEqual([4, 4000]);
  });

  /** @scenario A row counts the runs it has fetched once they are newer than the list */
  it("keeps the list's count while the runs are behind it", () => {
    const result = view({ runs: [runs[0]!] });
    expect([result.fresh, result.runCount, result.lastStartedAt]).toEqual([false, 3, undefined]);
  });
});

describe("given a first run that is going and has reported nothing yet", () => {
  const first: ExperimentRun = {
    ...runs[0]!,
    timestamps: { createdAt: 3000, updatedAt: NOW - 10 },
    summary: { evaluations: {} },
  };
  const listed = (timestamps: object) =>
    row({ runsSummary: { count: 1, latestRun: { timestamps } } });

  /** @scenario A first run waits for its results instead of saying there are no evaluators */
  it("says results are on their way, not that there are no evaluators", () => {
    const result = view({
      experiment: listed({ createdAt: 3000, updatedAt: NOW - 10 }),
      runs: [first],
    });
    expect(result.state).toBe("waiting");
  });

  /** @scenario A row reads Waiting only while its run is going */
  it("waits for nothing once an unfinished run has been left alone and reads Stopped", () => {
    const idle = { ...first, timestamps: { createdAt: 3000, updatedAt: 3000 } };
    const result = view({
      experiment: listed({ createdAt: 3000, updatedAt: 3000 }),
      runs: [idle],
    });
    expect(result.status).toBe("stopped");
    expect(result.state).toBe("no-evaluators");
  });

  /** @scenario A first run waits for its results instead of saying there are no evaluators */
  it("keeps saying there are no evaluators once the run has ended with none", () => {
    const ended = { ...first, timestamps: { ...first.timestamps, finishedAt: NOW - 5 } };
    const result = view({
      experiment: listed({ createdAt: 3000, updatedAt: NOW - 10, finishedAt: NOW - 5 }),
      runs: [ended],
    });
    expect(result.state).toBe("no-evaluators");
  });
});

describe("given the evaluators of an experiment's runs", () => {
  const withEvaluations = (
    n: number,
    evaluations: ExperimentRun["summary"]["evaluations"],
    ended = true,
  ): ExperimentRun => ({
    ...runOf(n, 0.5),
    timestamps: ended
      ? { createdAt: n * 1000, updatedAt: n * 1000, finishedAt: n * 1000 + 1 }
      : { createdAt: n * 1000, updatedAt: NOW - 10 },
    summary: { evaluations },
  });
  const exact = { name: "Exact match", averageScore: 0.4, averagePassed: 0.4 };
  const helpful = { name: "Helpfulness", averageScore: 56.73 };
  const nothingListed = row({
    runsSummary: { count: 2, latestRun: { timestamps: { createdAt: 2000, updatedAt: NOW - 10 } } },
  });

  /** @scenario The default metric does not depend on the order evaluators come in */
  it("leads with the same metric whatever order the evaluators arrive in", () => {
    const forward = withEvaluations(1, { a: exact, b: helpful });
    const backward = withEvaluations(1, { b: helpful, a: exact });
    const lead = (run: ExperimentRun) =>
      view({ experiment: nothingListed, runs: [run, withEvaluations(2, run.summary.evaluations)] })
        .metric?.label;
    expect(lead(forward)).toBe(lead(backward));
  });

  /** @scenario The default metric does not depend on the order evaluators come in */
  it("does not flip to an evaluator that only the live run reports so far", () => {
    const endedRun = withEvaluations(1, { b: helpful });
    const liveRun = withEvaluations(2, { a: exact }, false);
    const result = view({ experiment: nothingListed, runs: [endedRun, liveRun] });
    expect(result.metric?.label).toBe("Helpfulness");
  });
});
