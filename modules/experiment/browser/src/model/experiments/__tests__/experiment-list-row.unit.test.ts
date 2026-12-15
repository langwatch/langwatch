import type { ExperimentRun } from "@langwatch/experiment-contract";
/** @see modules/experiment/specs/experiment-list-page.feature */
import { describe, expect, it } from "vitest";

import { experimentPathOf } from "../experiment-list-paths.ts";
import * as rowModule from "../experiment-list-row.ts";
import {
  datasetNameOf,
  experimentTypeLabel,
  lastRunStartedOf,
  runsMayBeCut,
  listedSummaryOf,
  shortDay,
  type ExperimentListRow,
} from "../experiment-list-row.ts";
import { runStatusOf, targetCountOfRun, RUN_STATUS_LABELS } from "../experiment-list-run-status.ts";

const stamp = (times: {
  createdAt?: number;
  updatedAt?: number;
  finishedAt?: number;
  stoppedAt?: number;
}) => ({
  createdAt: 0,
  updatedAt: 0,
  ...times,
});

const row = (overrides: Partial<ExperimentListRow> = {}): ExperimentListRow => ({
  id: "e1",
  slug: "my-exp",
  name: "My exp",
  type: "BATCH_EVALUATION_V2",
  createdAt: new Date(0),
  archivedAt: null,
  projectId: "p",
  updatedAt: 0,
  workflowId: null,
  workbenchState: null,
  runsSummary: { count: 1, latestRun: {} },
  ...overrides,
});

describe("given an experiment row", () => {
  describe("when its name is linked", () => {
    it("leads an SDK experiment to the results page", () => {
      expect(experimentPathOf({ projectSlug: "proj", experiment: row() })).toBe(
        "/proj/experiments/my-exp",
      );
    });

    it("leads a workbench experiment to the workbench", () => {
      expect(
        experimentPathOf({ projectSlug: "proj", experiment: row({ type: "EVALUATIONS_V3" }) }),
      ).toBe("/proj/experiments/workbench/my-exp");
    });
  });

  describe("when the dataset is looked up", () => {
    const workbench = {
      activeDatasetId: "d2",
      datasets: [
        { id: "d1", name: "first" },
        { id: "d2", name: "second" },
      ],
    };

    it("reads the workbench's active dataset once its setup is loaded", () => {
      expect(datasetNameOf({ row: row({ type: "EVALUATIONS_V3" }), workbench })).toBe("second");
    });

    it("reads the workflow's dataset when the row lists one", () => {
      expect(datasetNameOf({ row: row({ dataset: { id: "ds_1", name: "tickets" } }) })).toBe(
        "tickets",
      );
    });

    it("prefers the list's dataset over the workbench setup", () => {
      const listed = row({ dataset: { id: "ds_1", name: "tickets" } });
      expect(datasetNameOf({ row: listed, workbench })).toBe("tickets");
    });

    it("names no dataset when the active one is not among the setup's", () => {
      const other = { activeDatasetId: "gone", datasets: workbench.datasets };
      expect(
        datasetNameOf({ row: row({ type: "EVALUATIONS_V3" }), workbench: other }),
      ).toBeUndefined();
    });

    it("says nothing for an SDK run that recorded none", () => {
      expect(datasetNameOf({ row: row() })).toBeUndefined();
      expect(datasetNameOf({ row: row(), workbench: { datasets: [] } })).toBeUndefined();
    });
  });

  describe("when the list's loosely typed fields are read", () => {
    it("narrows the metric and timestamps, and drops what does not parse", () => {
      const good = row({
        runsSummary: {
          count: 1,
          primaryMetric: { name: "correct", averageScore: 1 },
          latestRun: { timestamps: stamp({ createdAt: 5 }) },
        },
      });
      expect(listedSummaryOf(good).primaryMetric?.name).toBe("correct");
      expect(listedSummaryOf(good).latestRun?.timestamps?.createdAt).toBe(5);
      const bad = row({
        runsSummary: {
          count: 1,
          primaryMetric: "x",
          latestRun: { timestamps: { createdAt: "y" } },
        },
      });
      expect(listedSummaryOf(bad)).toEqual({
        count: 1,
        primaryMetric: undefined,
        latestRun: { timestamps: undefined },
      });
    });

    it("labels a known task, and falls back to the type for an unknown one", () => {
      expect(experimentTypeLabel(row({ workbenchState: { task: "scan" } }))).toBe(
        "Vulnerability scan",
      );
      expect(experimentTypeLabel(row({ workbenchState: { task: "toString" } }))).toBe("SDK");
      expect(experimentTypeLabel(row({ workbenchState: {} }))).toBe("SDK");
    });
  });

  describe("when the latest run's timestamps are read", () => {
    const now = 1_000_000_000;
    const status = (timestamps: ReturnType<typeof stamp> | null, count = 1) =>
      runStatusOf({
        runsSummary: { count, latestRun: { timestamps: timestamps ?? undefined } },
        nowMs: now,
      });

    it("is completed once finished, stopped once stopped", () => {
      expect(status(stamp({ finishedAt: now - 1 }))).toBe("completed");
      expect(status(stamp({ stoppedAt: now - 1 }))).toBe("stopped");
    });

    it("is running while recently touched and unfinished", () => {
      expect(status(stamp({ updatedAt: now - 1000 }))).toBe("running");
    });

    /** @scenario An unfinished run left alone reads Stopped */
    it("is stopped, not finished, when unfinished and untouched for over five minutes", () => {
      expect(status(stamp({ updatedAt: now - 3_600_000 }))).toBe("stopped");
      expect(status(stamp({ updatedAt: now - 5 * 60 * 1000 - 1 }))).toBe("stopped");
    });

    it("is none with no runs, and finished when the list gives no times at all", () => {
      expect(status(null, 0)).toBe("none");
      expect(status(stamp({ updatedAt: 1 }), 0)).toBe("none");
      expect(status(null)).toBe("completed");
    });

    it("starts the last run at the run's start, and has no start for an experiment that never ran", () => {
      const withRun = row({
        updatedAt: 9_000,
        runsSummary: { count: 1, latestRun: { timestamps: stamp({ createdAt: 4_000 }) } },
      });
      expect(lastRunStartedOf(withRun)).toBe(4_000);
      expect(lastRunStartedOf(row({ updatedAt: 9_000 }))).toBeUndefined();
    });
  });
});

const runOf = (overrides: Partial<ExperimentRun> = {}): ExperimentRun => ({
  experimentId: "e",
  runId: "r",
  workflowVersion: null,
  timestamps: stamp({}),
  summary: { evaluations: {} },
  ...overrides,
});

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

describe("given the targets a run recorded", () => {
  /** @scenario A run that recorded no targets shows no target count */
  it("counts them, and has no count and no items when it recorded none", () => {
    const three = runOf({ targets: [targetOf("a"), targetOf("b"), targetOf("c")], total: 600 });
    expect(targetCountOfRun({ run: three })).toBe(3);
    const bare = runOf({ total: 600 });
    expect(targetCountOfRun({ run: bare })).toBeUndefined();
    expect(targetCountOfRun({ run: runOf({ targets: [] }) })).toBeUndefined();
    expect(targetCountOfRun({ run: runOf({ targets: null }) })).toBeUndefined();
    expect(targetCountOfRun({ run: undefined })).toBeUndefined();
  });

  /** @scenario A closed row shows no item count */
  it("has no item count helper: cells also hold comparison and scoped work", () => {
    const targets = [targetOf("a"), targetOf("b")];
    expect(targetCountOfRun({ run: runOf({ targets, total: 30 }) })).toBe(2);
    expect("itemCountOfRun" in rowModule).toBe(false);
  });

  it("says Finished, not Completed, for a run that ended", () => {
    expect(RUN_STATUS_LABELS.completed).toBe("Finished");
  });
});

describe("given the day a run started", () => {
  /** @scenario A row shows its last run's day in short form */
  it("reads month and day, with the year only when it is not this one", () => {
    const sep25 = Date.UTC(2026, 8, 25, 12);
    const now = Date.UTC(2026, 9, 12, 12);
    expect(shortDay({ epochMs: sep25, nowMs: now })).toBe("Sep 25");
    expect(shortDay({ epochMs: sep25, nowMs: Date.UTC(2027, 0, 5, 12) })).toBe("Sep 25, 2026");
  });
});

describe("given a search that read every experiment at once", () => {
  /** @scenario A search over more runs than the server reads says older runs may be missing */
  it("warns only when the listed run counts reach the server's read limit", () => {
    const counted = (count: number) => row({ runsSummary: { count, latestRun: {} } });
    expect(runsMayBeCut({ rows: [counted(4_000), counted(5_999)] })).toBe(false);
    expect(runsMayBeCut({ rows: [counted(4_000), counted(6_000)] })).toBe(true);
    expect(runsMayBeCut({ rows: [] })).toBe(false);
  });

  /** @scenario A search over more runs than the server reads says older runs may be missing */
  it("reads the limit per page of 100, as the server reads each page on its own", () => {
    const counted = (count: number) => row({ runsSummary: { count, latestRun: {} } });
    const spread = Array.from({ length: 150 }, () => counted(70));
    expect(runsMayBeCut({ rows: spread })).toBe(false);
    const heavy = Array.from({ length: 150 }, () => counted(100));
    expect(runsMayBeCut({ rows: heavy })).toBe(true);
  });
});
