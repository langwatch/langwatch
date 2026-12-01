import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import {
  ExperimentRunSizeRepository,
  type ExperimentRunCount,
  type ExperimentRunRead,
  type ExperimentRunResultSize,
  type ExperimentRunTargetSize,
  type ExperimentRunTimes,
} from "../../../../repositories/experiment-run-size.repository.ts";
import { MemoryExperimentRepository } from "../../../../repositories/memory/memory.experiment.repository.ts";
import {
  ExperimentRunSizeService,
  MEASURED_RUNS_PER_CALL,
} from "../experiment-run-size.service.ts";

const NOW_MS = Date.parse("2026-11-02T10:00:00Z");
const DEADLINE_MS = NOW_MS + 20_000;

type Batch = Readonly<{ read: "targets" | "results"; runIds: string[]; timeoutMs: number }>;

/** Holds runs of 10 rows and 2 targets each, moves a clock per read and records what it served. */
class SeededRunSizes extends ExperimentRunSizeRepository {
  readonly served: Batch[] = [];
  /** Reads of which runs to measure, and of the run counts. */
  picked = 0;
  readonly clock = { ms: NOW_MS };

  constructor(
    private readonly seed: {
      runs?: readonly ExperimentRunTimes[];
      /** The run counts pass their limit; runs too big to read in one query. */
      countsAreTooBig?: boolean;
      tooBigRunIds?: readonly string[];
      /** Runs written again after they were picked, so the write named is gone. */
      rewrittenRunIds?: readonly string[];
      /** How long each read takes. */
      readMs?: number;
    },
  ) {
    super();
  }

  async findCounts(): Promise<ExperimentRunRead<ExperimentRunCount>> {
    this.picked += 1;
    return this.seed.countsAreTooBig ? { capped: true } : { capped: false, rows: [] };
  }

  async findNewestRuns({
    experimentIds,
    perExperiment,
  }: {
    experimentIds: readonly string[];
    perExperiment: number;
  }): Promise<ExperimentRunRead<ExperimentRunTimes>> {
    this.picked += 1;
    const rows = experimentIds.flatMap((id) =>
      (this.seed.runs ?? []).filter((run) => run.experimentId === id).slice(0, perExperiment),
    );
    return { capped: false, rows };
  }

  async findTargetSizes(input: {
    runs: readonly ExperimentRunTimes[];
    timeoutMs: number;
  }): Promise<ExperimentRunRead<ExperimentRunTargetSize>> {
    const kept = input.runs.filter((run) => !this.seed.rewrittenRunIds?.includes(run.runId));
    return this.serve({
      ...input,
      kept,
      read: "targets",
      row: ({ runId }) => ({ runId, targets: 2, metadataKeys: 1, targetsBytes: 50 }),
    });
  }

  async findResultSizes(input: {
    runs: readonly ExperimentRunTimes[];
    timeoutMs: number;
  }): Promise<ExperimentRunRead<ExperimentRunResultSize>> {
    return this.serve({
      ...input,
      read: "results",
      row: ({ runId }) => ({
        runId,
        rows: 10,
        targets: 2,
        evaluators: 1,
        items: 30,
        itemsBytes: 900,
        biggestCellBytes: 70,
      }),
    });
  }

  private serve<Row>({
    read,
    runs,
    kept = runs,
    timeoutMs,
    row,
  }: {
    read: Batch["read"];
    runs: readonly ExperimentRunTimes[];
    kept?: readonly ExperimentRunTimes[];
    timeoutMs: number;
    row: (run: ExperimentRunTimes) => Row;
  }): ExperimentRunRead<Row> {
    const runIds = runs.map((run) => run.runId);
    this.served.push({ read, runIds, timeoutMs });
    this.clock.ms += this.seed.readMs ?? 0;
    if (runIds.some((runId) => this.seed.tooBigRunIds?.includes(runId))) return { capped: true };
    return { capped: false, rows: kept.map(row) };
  }
}

const runOf = (experimentId: string, runId: string): ExperimentRunTimes => ({
  experimentId,
  runId,
  createdAt: NOW_MS,
  updatedAt: NOW_MS,
  finishedAt: null,
  stoppedAt: null,
});

const runsOf = (experimentId: string, count: number): ExperimentRunTimes[] =>
  Array.from({ length: count }, (_, index) => runOf(experimentId, `${experimentId}-${index}`));

function serviceOver(sizes: SeededRunSizes) {
  const service = ExperimentRunSizeService.create({
    experiments: MemoryExperimentRepository.create(),
    sizes,
    now: () => Temporal.Instant.fromEpochMilliseconds(sizes.clock.ms),
  });
  const find = (experimentIds: string[], deadlineAtMs = DEADLINE_MS) =>
    service.findRunSizes({ projectId: "p", experimentIds, deadlineAtMs });
  return { service, find };
}

describe("ExperimentRunSizeService", () => {
  describe("given experiments without a run", () => {
    /** @scenario "An experiment without runs has no run sizes" */
    it("answers one empty row each, in the order named", async () => {
      const sizes = new SeededRunSizes({});

      expect(await serviceOver(sizes).find(["b", "a"])).toEqual([
        { experimentId: "b", runs: [], capped: false },
        { experimentId: "a", runs: [], capped: false },
      ]);
      expect(sizes.served).toEqual([]);
    });
  });

  describe("given ten experiments of 25 runs", () => {
    /** @scenario "The measured runs are shared out over the experiments named" */
    it("measures a tenth of a call's runs of each", async () => {
      const ids = Array.from({ length: 10 }, (_, index) => `experiment_${index}`);
      const sizes = new SeededRunSizes({ runs: ids.flatMap((id) => runsOf(id, 25)) });

      const answer = await serviceOver(sizes).find(ids);

      expect(answer.map(({ runs }) => runs.length)).toEqual(
        ids.map(() => MEASURED_RUNS_PER_CALL / 10),
      );
      expect(answer[0]?.runs[0]).toMatchObject({
        runId: "experiment_0-0",
        rows: 10,
        itemsBytes: 900,
      });
      expect(sizes.served.map(({ runIds }) => runIds.length)).toEqual(
        Array.from({ length: 20 }, () => MEASURED_RUNS_PER_CALL / 10),
      );
    });
  });

  describe("given an experiment that passes a read limit", () => {
    /** @scenario "One slow experiment is capped alone" */
    it("caps it and measures the other", async () => {
      const sizes = new SeededRunSizes({
        runs: [runOf("slow", "s1"), runOf("quick", "q1")],
        tooBigRunIds: ["s1"],
      });

      const [slow, quick] = await serviceOver(sizes).find(["slow", "quick"]);

      expect(slow).toEqual({ experimentId: "slow", runs: [], capped: true });
      expect(quick).toMatchObject({ capped: false, runs: [{ runId: "q1", rows: 10 }] });
    });

    /** @scenario "An experiment past a read limit has its newest run measured alone" */
    it("measures its newest run alone", async () => {
      const sizes = new SeededRunSizes({
        runs: [runOf("a", "new"), runOf("a", "old")],
        tooBigRunIds: ["old"],
      });

      const [size] = await serviceOver(sizes).find(["a"]);

      expect(size).toMatchObject({ capped: true, runs: [{ runId: "new", rows: 10 }] });
    });
  });

  describe("when the deadline passes while an experiment is measured", () => {
    /** @scenario "No read starts past the call's deadline" */
    it("caps the rest without a read, and ends each read by the deadline", async () => {
      const sizes = new SeededRunSizes({
        runs: [runOf("a", "1"), runOf("b", "2")],
        readMs: 15_000,
      });

      const [first, second] = await serviceOver(sizes).find(["a", "b"]);

      expect(first).toMatchObject({ capped: false, runs: [{ runId: "1" }] });
      expect(second).toEqual({ experimentId: "b", runs: [], capped: true });
      expect(sizes.served).toEqual([
        { read: "targets", runIds: ["1"], timeoutMs: 8_000 },
        { read: "results", runIds: ["1"], timeoutMs: 5_000 },
      ]);
    });
  });

  describe("given a run written again after it was picked", () => {
    /** @scenario "A run written again while it is measured is capped, not read as empty" */
    it("measures the newest run alone, and caps when that one is the one written again", async () => {
      const runs = [runOf("a", "new"), runOf("a", "old")];
      const measured = async (rewritten: string) =>
        serviceOver(new SeededRunSizes({ runs, rewrittenRunIds: [rewritten] })).find(["a"]);

      expect(await measured("old")).toMatchObject([{ capped: true, runs: [{ runId: "new" }] }]);
      expect(await measured("new")).toEqual([{ experimentId: "a", runs: [], capped: true }]);
    });
  });

  describe("when less time is left than a query takes", () => {
    /** @scenario "No read starts past the call's deadline" */
    it.each([0, 999])("starts no read with %d ms left", async (left) => {
      const sizes = new SeededRunSizes({ runs: [runOf("a", "1")] });
      const { service, find } = serviceOver(sizes);

      expect(await find(["a"], NOW_MS + left)).toEqual([
        { experimentId: "a", runs: [], capped: true },
      ]);
      await expect(
        service.findRunTotals({ projectId: "p", deadlineAtMs: NOW_MS + left }),
      ).rejects.toMatchObject({ code: "clickhouse_overloaded" });
      expect(sizes.served).toEqual([]);
      expect(sizes.picked).toBe(0);
    });

    it("reads with a second left", async () => {
      const sizes = new SeededRunSizes({ runs: [runOf("a", "1")] });

      expect(await serviceOver(sizes).find(["a"], NOW_MS + 1_000)).toMatchObject([
        { capped: false, runs: [{ runId: "1" }] },
      ]);
      expect(sizes.served.map(({ timeoutMs }) => timeoutMs)).toEqual([1_000, 1_000]);
    });
  });

  describe("when the run counts pass their limit", () => {
    /** @scenario "Run counts past their limit are refused as overloaded" */
    it("refuses with clickhouse_overloaded", async () => {
      const { service } = serviceOver(new SeededRunSizes({ countsAreTooBig: true }));

      await expect(
        service.findRunTotals({ projectId: "p", deadlineAtMs: DEADLINE_MS }),
      ).rejects.toMatchObject({ code: "clickhouse_overloaded" });
    });
  });
});
