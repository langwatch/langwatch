import { describe, expect, it } from "vitest";

import type { ExperimentRunResultSize } from "../../repositories/experiment-run-size.repository.ts";
import { foldRunSizes, p95Of } from "../experiment-run-size.rules.ts";

const NOW = Date.parse("2026-11-02T10:00:00Z");
const MINUTE = 60 * 1000;

const run = (runId: string, over: { targets?: number; metadataKeys?: number } = {}) => ({
  experimentId: "experiment_1",
  runId,
  createdAt: NOW,
  updatedAt: NOW,
  targets: 0,
  metadataKeys: 0,
  ...over,
});
const result = (
  runId: string,
  over: Partial<ExperimentRunResultSize> = {},
): [string, ExperimentRunResultSize] => [
  runId,
  {
    experimentId: "experiment_1",
    runId,
    rows: 0,
    targets: 0,
    evaluators: 0,
    biggestCellBytes: 0,
    ...over,
  },
];
const totals = (over: { unfinishedRuns?: number; lastUnfinishedUpdateAt?: number } = {}) => ({
  experimentId: "experiment_1",
  runs: 3,
  unfinishedRuns: 0,
  lastRunAt: NOW - MINUTE,
  ...over,
});
const fold = (over: Partial<Parameters<typeof foldRunSizes>[0]>) =>
  foldRunSizes({
    experimentId: "experiment_1",
    totals: totals(),
    runs: [],
    results: new Map(),
    nowMs: NOW,
    ...over,
  });

describe("foldRunSizes", () => {
  describe("given three measured runs", () => {
    /** @scenario "Sizes of an experiment are folded from its measured runs" */
    it("answers the p95 rows and the highest of every size", () => {
      const sizes = fold({
        runs: [run("a", { targets: 2 }), run("b", { metadataKeys: 4 }), run("c")],
        results: new Map([
          result("a", { rows: 10, targets: 1, evaluators: 3 }),
          result("b", { rows: 20, targets: 5 }),
          result("c", { rows: 400, biggestCellBytes: 9_000 }),
        ]),
      });

      expect(sizes).toEqual({
        experimentId: "experiment_1",
        runs: 3,
        measuredRuns: 3,
        unfinishedRuns: 0,
        running: false,
        lastRunAt: NOW - MINUTE,
        rowsPerRunP95: 400,
        rowsPerRunMax: 400,
        targets: 5,
        evaluators: 3,
        metadataKeys: 4,
        biggestCellBytes: 9_000,
      });
    });

    it("counts a run that stored no result as zero rows", () => {
      const sizes = fold({ runs: [run("a"), run("b")], results: new Map([result("a")]) });

      expect(sizes).toMatchObject({ measuredRuns: 2, rowsPerRunMax: 0, rowsPerRunP95: 0 });
    });
  });

  describe("given an unfinished run", () => {
    /** @scenario "A run counts as running while it is unfinished and was written in the last five minutes" */
    it.each([
      { minutesAgo: 4, running: true },
      { minutesAgo: 6, running: false },
    ])("written $minutesAgo minutes ago, running is $running", ({ minutesAgo, running }) => {
      const sizes = fold({
        totals: totals({ unfinishedRuns: 1, lastUnfinishedUpdateAt: NOW - minutesAgo * MINUTE }),
      });

      expect(sizes).toMatchObject({ running, unfinishedRuns: 1 });
    });
  });
});

describe("p95Of", () => {
  it.each([
    { values: [], expected: 0 },
    { values: [7], expected: 7 },
    { values: Array.from({ length: 20 }, (_, index) => index + 1), expected: 19 },
    { values: Array.from({ length: 100 }, (_, index) => 100 - index), expected: 95 },
  ])("answers the nearest rank, $expected", ({ values, expected }) => {
    expect(p95Of(values)).toBe(expected);
  });
});
