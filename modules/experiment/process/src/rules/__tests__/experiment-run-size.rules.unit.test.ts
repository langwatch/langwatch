import { describe, expect, it } from "vitest";

import {
  isDatedRun,
  runSizeOf,
  runSizeWindowOf,
  runTotalsOf,
} from "../experiment-run-size.rules.ts";

const NOW = Date.parse("2026-11-02T10:00:00Z");
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

const run = (over: { createdAt?: number; updatedAt?: number } = {}) => ({
  experimentId: "experiment_1",
  runId: "run-1",
  createdAt: NOW - MINUTE,
  updatedAt: NOW,
  finishedAt: NOW,
  stoppedAt: null,
  ...over,
});

describe("runTotalsOf", () => {
  describe("given an unfinished run", () => {
    /** @scenario "A run counts as running while it is unfinished and was written in the last five minutes" */
    it.each([
      { minutesAgo: 4, running: true },
      { minutesAgo: 6, running: false },
    ])("written $minutesAgo minutes ago, running is $running", ({ minutesAgo, running }) => {
      const count = {
        experimentId: "experiment_1",
        runs: 3,
        unfinishedRuns: 1,
        lastRunAt: NOW - MINUTE,
        lastRunAtAsOf: 0,
        lastUnfinishedUpdateAt: NOW - minutesAgo * MINUTE,
      };

      expect(runTotalsOf({ count, nowMs: NOW })).toEqual({
        experimentId: "experiment_1",
        runs: 3,
        unfinishedRuns: 1,
        running,
        lastRunAt: NOW - MINUTE,
        lastRunAtAsOf: 0,
      });
    });
  });
});

describe("runSizeWindowOf", () => {
  /** @scenario "A run's window follows its own times" */
  it("reads a dated run around its writes and an undated one in the month before its last", () => {
    expect(runSizeWindowOf(run())).toEqual({ from: NOW - MINUTE - DAY, to: NOW + DAY });
    expect(runSizeWindowOf(run({ createdAt: 0 }))).toEqual({ from: NOW - 32 * DAY, to: NOW + DAY });
  });

  it("calls a run without any time undated", () => {
    expect(isDatedRun(run({ createdAt: 0 }))).toBe(true);
    expect(isDatedRun(run({ createdAt: 0, updatedAt: 0 }))).toBe(false);
  });
});

describe("runSizeOf", () => {
  it("takes the larger of the declared and the stored targets, and zeros for what is absent", () => {
    const target = { runId: "run-1", targets: 4, metadataKeys: 2, targetsBytes: 900 };
    const result = {
      runId: "run-1",
      rows: 3,
      targets: 5,
      evaluators: 1,
      items: 20,
      itemsBytes: 4_000,
      biggestCellBytes: 700,
    };

    expect(runSizeOf({ run: run(), target, result })).toMatchObject({
      rows: 3,
      targets: 5,
      metadataKeys: 2,
      targetsBytes: 900,
      items: 20,
      itemsBytes: 4_000,
    });
    expect(runSizeOf({ run: run(), target, result: undefined })).toMatchObject({
      rows: 0,
      targetsBytes: 900,
      items: 0,
      finishedAt: NOW,
      stoppedAt: null,
    });
  });
});
