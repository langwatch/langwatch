import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import type {
  ExperimentRunShape,
  ExperimentRunSizeRepository,
} from "../../../../repositories/experiment-run-size.repository.ts";
import { MemoryExperimentRunSizeRepository } from "../../../../repositories/memory/memory.experiment-run-size.repository.ts";
import { MemoryExperimentRepository } from "../../../../repositories/memory/memory.experiment.repository.ts";
import {
  ExperimentRunSizeService,
  MEASURED_RUNS_PER_EXPERIMENT,
  RUNS_PER_RESULT_SIZE_QUERY,
} from "../experiment-run-size.service.ts";

const NOW = Temporal.Instant.from("2026-11-02T10:00:00Z");

function serviceOver(sizes: ExperimentRunSizeRepository) {
  return ExperimentRunSizeService.create({
    experiments: MemoryExperimentRepository.create(),
    sizes,
    now: () => NOW,
  });
}

describe("ExperimentRunSizeService", () => {
  describe("given experiments nobody has run", () => {
    /** @scenario "An experiment without runs answers zeros" */
    it("answers one zero row each, in the order named", async () => {
      const service = serviceOver(MemoryExperimentRunSizeRepository.create());

      const sizes = await service.findRunSizes({ projectId: "p", experimentIds: ["b", "a"] });

      expect(sizes.map((size) => size.experimentId)).toEqual(["b", "a"]);
      expect(sizes[0]).toMatchObject({ runs: 0, measuredRuns: 0, lastRunAt: null, running: false });
    });
  });

  describe("given no experiment is named", () => {
    it("reads nothing", async () => {
      const sizes = MemoryExperimentRunSizeRepository.create();
      const findTotals = vi.spyOn(sizes, "findTotals");

      expect(await serviceOver(sizes).findRunSizes({ projectId: "p", experimentIds: [] })).toEqual(
        [],
      );
      expect(findTotals).not.toHaveBeenCalled();
    });
  });

  describe("given more measured runs than one read holds", () => {
    /** @scenario "Result sizes are read a bounded number of runs at a time" */
    it("reads them in batches, newest first, and leaves none out", async () => {
      const total = RUNS_PER_RESULT_SIZE_QUERY * 2 + 1;
      const runs = Array.from({ length: total }, (_, index): ExperimentRunShape => ({
        experimentId: "experiment_1",
        runId: `run_${index}`,
        createdAt: index,
        updatedAt: index,
        targets: 1,
        metadataKeys: 0,
      }));
      const asked: number[][] = [];
      const newestAsks: number[] = [];
      const sizes: ExperimentRunSizeRepository = MemoryExperimentRunSizeRepository.create();
      vi.spyOn(sizes, "findNewestRuns").mockImplementation(async ({ perExperiment }) => {
        newestAsks.push(perExperiment);
        return runs;
      });
      vi.spyOn(sizes, "findResultSizes").mockImplementation(async ({ runs: batch }) => {
        asked.push(batch.map((run) => run.createdAt));
        return batch.map(({ experimentId, runId, createdAt }) => ({
          experimentId,
          runId,
          rows: createdAt + 1,
          targets: 1,
          evaluators: 0,
          biggestCellBytes: 0,
        }));
      });
      const service = serviceOver(sizes);

      const [size] = await service.findRunSizes({
        projectId: "p",
        experimentIds: ["experiment_1"],
      });

      expect(newestAsks).toEqual([MEASURED_RUNS_PER_EXPERIMENT]);
      expect(asked.map((batch) => batch.length)).toEqual([
        RUNS_PER_RESULT_SIZE_QUERY,
        RUNS_PER_RESULT_SIZE_QUERY,
        1,
      ]);
      expect(asked.flat()).toEqual(runs.map((run) => run.createdAt).toReversed());
      expect(size).toMatchObject({ measuredRuns: total, rowsPerRunMax: total });
    });
  });
});
