/**
 * Run sizes computed by ClickHouse over the shipped schema.
 * @see modules/experiment/specs/experiment-run-sizes.feature
 *
 * @integration
 * @vitest-environment node
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { vendorQueryClient } from "@langwatch/clickhouse-client/testing";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  deleteMigratedTenantRows,
  startMigratedClickHouse,
} from "../../../__tests__/migrated-clickhouse.harness.ts";
import {
  EXPERIMENT_ID_INDEXES,
  EXPERIMENT_SECOND_ID_INDEXES,
} from "../clickhouse.experiment-id-indexes.database.ts";
import { ClickHouseExperimentRunSizeRepository } from "../clickhouse.experiment-run-size.repository.ts";

const projectId = `test-run-size-${nanoid()}`;
const otherProjectId = `test-run-size-other-${nanoid()}`;
const AT = Date.parse("2026-10-05T10:00:00Z");
const MINUTE = 60 * 1000;

let client: ClickHouseClient;
let repository: ClickHouseExperimentRunSizeRepository;

const repositoryWith = (options: { maxBytesToRead?: number } = {}) =>
  ClickHouseExperimentRunSizeRepository.create(
    vendorQueryClient({
      vendor: client,
      indexes: [...EXPERIMENT_ID_INDEXES, ...EXPERIMENT_SECOND_ID_INDEXES],
    }),
    options,
  );

async function seedRun({
  tenant = projectId,
  experimentId,
  runId,
  createdAt = AT,
  updatedAt = createdAt,
  finishedAt = updatedAt,
  startedAt = createdAt,
  targets = [],
}: {
  tenant?: string;
  experimentId: string;
  runId: string;
  createdAt?: number;
  updatedAt?: number;
  finishedAt?: number | null;
  startedAt?: number;
  targets?: unknown[];
}): Promise<void> {
  await client.insert({
    table: "experiment_runs",
    format: "JSONEachRow",
    values: [
      {
        ProjectionId: nanoid(),
        TenantId: tenant,
        RunId: runId,
        ExperimentId: experimentId,
        Version: "v1",
        Total: 0,
        Progress: 0,
        Targets: JSON.stringify(targets),
        CreatedAt: new Date(createdAt).toISOString(),
        UpdatedAt: new Date(updatedAt).toISOString(),
        StartedAt: new Date(startedAt).toISOString(),
        FinishedAt: finishedAt === null ? null : new Date(finishedAt).toISOString(),
      },
    ],
  });
}

type SeededItem = {
  row: number;
  target?: string;
  evaluator?: string;
  entry?: string;
  predicted?: string;
  details?: string;
  occurredAt?: number;
};

async function seedItems({
  tenant = projectId,
  experimentId,
  runId,
  items,
}: {
  tenant?: string;
  experimentId: string;
  runId: string;
  items: SeededItem[];
}): Promise<void> {
  await client.insert({
    table: "experiment_run_items",
    format: "JSONEachRow",
    values: items.map((item) => ({
      ProjectionId: nanoid(),
      TenantId: tenant,
      RunId: runId,
      ExperimentId: experimentId,
      RowIndex: item.row,
      TargetId: item.target ?? "target-a",
      ResultType: item.evaluator ? "evaluator" : "target",
      DatasetEntry: item.entry ?? "",
      Predicted: item.predicted ?? null,
      EvaluatorId: item.evaluator ?? null,
      EvaluationStatus: item.evaluator ? "processed" : "",
      EvaluationDetails: item.details ?? null,
      OccurredAt: new Date(item.occurredAt ?? AT).toISOString(),
    })),
  });
}

const TIMEOUT_MS = 30_000;

async function rowsOf<Row>(
  read: Promise<Readonly<{ capped: false; rows: readonly Row[] }> | Readonly<{ capped: true }>>,
): Promise<readonly Row[]> {
  const answer = await read;
  if (answer.capped) throw new Error("the read was capped");
  return answer.rows;
}

const newestRuns = (experimentIds: string[], perExperiment = 50) =>
  rowsOf(
    repository.findNewestRuns({ projectId, experimentIds, perExperiment, timeoutMs: TIMEOUT_MS }),
  );

const counts = (experimentIds: string[], asOfMs = AT + 60 * MINUTE) =>
  rowsOf(repository.findCounts({ projectId, experimentIds, asOfMs, timeoutMs: TIMEOUT_MS }));

/** The result sizes of an experiment's newest runs. */
async function resultSizes(experimentId: string) {
  const runs = await newestRuns([experimentId]);
  return rowsOf(
    repository.findResultSizes({ projectId, experimentId, runs, timeoutMs: TIMEOUT_MS }),
  );
}

async function targetSizes(experimentId: string) {
  const runs = await newestRuns([experimentId]);
  return rowsOf(
    repository.findTargetSizes({ projectId, experimentId, runs, timeoutMs: TIMEOUT_MS }),
  );
}

beforeAll(async () => {
  ({ client } = await startMigratedClickHouse());
  repository = repositoryWith();
});

afterAll(async () => {
  for (const tenantId of [projectId, otherProjectId]) {
    await deleteMigratedTenantRows({
      client,
      tenantId,
      tables: ["experiment_runs", "experiment_run_items"],
    });
  }
});

describe("ClickHouseExperimentRunSizeRepository", () => {
  describe("given a run of 3 rows over 2 targets with 2 evaluators", () => {
    /** @scenario "Run sizes count rows, targets, evaluators, metadata keys and the biggest cell" */
    it("counts them and answers the longest stored value in bytes", async () => {
      const experimentId = `experiment-${nanoid()}`;
      const targets = [
        { id: "target-a", metadata: { temperature: 1, _lwRunRepeat: 2 } },
        { id: "target-b", metadata: { temperature: 2, "customer key": "x" } },
      ];
      await seedRun({ experimentId, runId: "run-1", targets });
      await seedItems({
        experimentId,
        runId: "run-1",
        items: [0, 1, 2].flatMap((row) => [
          { row, target: "target-a", entry: "e".repeat(10) },
          { row, target: "target-b", predicted: "é".repeat(700) },
          { row, target: "target-a", evaluator: "check-a", details: "d".repeat(20) },
          { row, target: "target-b", evaluator: "check-b" },
        ]),
      });

      expect(await newestRuns([experimentId])).toEqual([
        {
          experimentId,
          runId: "run-1",
          createdAt: AT,
          updatedAt: AT,
          finishedAt: AT,
          stoppedAt: null,
        },
      ]);
      expect(await targetSizes(experimentId)).toEqual([
        {
          runId: "run-1",
          targets: 2,
          metadataKeys: 2,
          targetsBytes: JSON.stringify(targets).length,
        },
      ]);
      expect(await resultSizes(experimentId)).toEqual([
        {
          runId: "run-1",
          rows: 3,
          targets: 2,
          evaluators: 2,
          items: 12,
          itemsBytes: 3 * (10 + 1_400 + 20),
          biggestCellBytes: 1_400,
        },
      ]);
    });

    it("reads a run whose stored targets are empty or not an array as none", async () => {
      const experimentId = `experiment-${nanoid()}`;
      await seedRun({ experimentId, runId: "run-1" });
      await client.command({
        query: `INSERT INTO experiment_runs (ProjectionId, TenantId, RunId, ExperimentId, Targets, CreatedAt, UpdatedAt, StartedAt)
          VALUES ({id:String}, {tenant:String}, 'run-2', {experimentId:String}, '', {at:DateTime64(3)}, {at:DateTime64(3)}, {at:DateTime64(3)})`,
        query_params: { id: nanoid(), tenant: projectId, experimentId, at: "2026-10-05 10:00:00" },
      });

      const sizes = await targetSizes(experimentId);

      expect(
        sizes.map(({ runId, targets, metadataKeys }) => [runId, targets, metadataKeys]),
      ).toEqual(
        expect.arrayContaining([
          ["run-1", 0, 0],
          ["run-2", 0, 0],
        ]),
      );
    });
  });

  describe("given one cell stored twice, the later one shorter", () => {
    /** @scenario "Run sizes read a rewritten result once, at its latest value" */
    it("counts the row once and measures the later value", async () => {
      const experimentId = `experiment-${nanoid()}`;
      await seedRun({ experimentId, runId: "run-1" });
      await seedItems({
        experimentId,
        runId: "run-1",
        items: [
          { row: 0, predicted: "p".repeat(5_000) },
          { row: 0, predicted: "p".repeat(30), occurredAt: AT + MINUTE },
        ],
      });

      expect(await resultSizes(experimentId)).toMatchObject([{ rows: 1, biggestCellBytes: 30 }]);
    });
  });

  describe("given a run stored as finished and then again as started", () => {
    /** @scenario "Run sizes read a run's latest state" */
    it("counts it once, unfinished, with its last write", async () => {
      const experimentId = `experiment-${nanoid()}`;
      await seedRun({ experimentId, runId: "run-1" });
      await seedRun({
        experimentId,
        runId: "run-1",
        updatedAt: AT + 2 * MINUTE,
        finishedAt: null,
      });
      await seedRun({ experimentId, runId: "run-2", createdAt: AT - MINUTE });

      expect(await counts([experimentId])).toEqual([
        {
          experimentId,
          runs: 2,
          unfinishedRuns: 1,
          lastRunAt: AT,
          lastRunAtAsOf: AT,
          lastUnfinishedUpdateAt: AT + 2 * MINUTE,
        },
      ]);
    });

    it("names no unfinished write when every run ended", async () => {
      const experimentId = `experiment-${nanoid()}`;
      await seedRun({ experimentId, runId: "run-1" });

      expect(await counts([experimentId])).toEqual([
        { experimentId, runs: 1, unfinishedRuns: 0, lastRunAt: AT, lastRunAtAsOf: AT },
      ]);
    });
  });

  describe("given another project holding the same experiment and run ids", () => {
    /** @scenario "Run sizes stay within one project" */
    it("counts only the named project's runs and cells", async () => {
      const experimentId = `experiment-${nanoid()}`;
      const ids = { experimentId, runId: "run-1" };
      await seedRun(ids);
      await seedItems({ ...ids, items: [{ row: 0, predicted: "short" }] });
      await seedRun({ ...ids, tenant: otherProjectId, createdAt: AT + MINUTE });
      await seedRun({ experimentId, runId: "run-2", tenant: otherProjectId });
      await seedItems({
        ...ids,
        tenant: otherProjectId,
        items: [0, 1].map((row) => ({ row, predicted: "p".repeat(900) })),
      });

      expect(await counts([experimentId])).toMatchObject([{ runs: 1, lastRunAt: AT }]);
      expect(await newestRuns([experimentId])).toHaveLength(1);
      expect(await resultSizes(experimentId)).toMatchObject([{ rows: 1, biggestCellBytes: 5 }]);
    });
  });

  describe("given one experiment with three runs and another with one", () => {
    /** @scenario "Run sizes measure the newest runs of each experiment" */
    it("answers each experiment's newest two, newest first", async () => {
      const busy = `experiment-${nanoid()}`;
      const quiet = `experiment-${nanoid()}`;
      for (const [index, runId] of ["oldest", "middle", "newest"].entries()) {
        await seedRun({ experimentId: busy, runId, createdAt: AT + index * MINUTE });
      }
      await seedRun({ experimentId: quiet, runId: "only", createdAt: AT - 60 * MINUTE });

      const runs = await newestRuns([busy, quiet], 2);

      expect(runs.map((run) => run.runId)).toEqual(["newest", "middle", "only"]);
    });
  });

  describe("given older runs that store large targets", () => {
    /** @scenario "Only the newest runs' stored targets are read" */
    it("sizes the newest run under a limit the older ones would pass", async () => {
      const experimentId = `experiment-${nanoid()}`;
      const large = [{ id: "target-a", prompt: "p".repeat(400_000), metadata: { a: 1 } }];
      for (let index = 0; index < 30; index += 1) {
        await seedRun({
          experimentId,
          runId: `run-${index}-${nanoid()}`,
          createdAt: AT + index * MINUTE,
          targets: large,
        });
      }
      const bounded = repositoryWith({ maxBytesToRead: 4_000_000 });
      const read = { projectId, timeoutMs: TIMEOUT_MS };

      const newest = await rowsOf(
        bounded.findNewestRuns({ ...read, experimentIds: [experimentId], perExperiment: 1 }),
      );
      const sizes = await rowsOf(bounded.findTargetSizes({ ...read, experimentId, runs: newest }));
      const all = await newestRuns([experimentId]);

      expect(sizes).toMatchObject([{ targets: 1, metadataKeys: 1 }]);
      expect(await bounded.findTargetSizes({ ...read, experimentId, runs: all })).toEqual({
        capped: true,
      });
    });
  });

  describe("given a run stored twice with different targets", () => {
    /** @scenario "A run whose write was repeated is sized at its latest write" */
    it("counts the later targets", async () => {
      const experimentId = `experiment-${nanoid()}`;
      const runId = "run-1";
      await seedRun({ experimentId, runId, targets: [{ id: "a" }] });
      const later = [{ id: "a" }, { id: "b" }, { id: "c" }];
      await seedRun({ experimentId, runId, updatedAt: AT + MINUTE, targets: later });

      expect(await targetSizes(experimentId)).toMatchObject([{ runId, targets: 3 }]);
    });
  });

  describe("given results larger than one read may take", () => {
    /** @scenario "A read past its limit answers that it was capped" */
    it("answers capped and no rows", async () => {
      const experimentId = `experiment-${nanoid()}`;
      await seedRun({ experimentId, runId: "run-1" });
      await seedItems({
        experimentId,
        runId: "run-1",
        items: Array.from({ length: 20 }, (_, row) => ({ row, predicted: "p".repeat(50_000) })),
      });
      const runs = await newestRuns([experimentId]);
      const read = { projectId, experimentId, runs, timeoutMs: TIMEOUT_MS };

      expect(await repositoryWith({ maxBytesToRead: 100_000 }).findResultSizes(read)).toEqual({
        capped: true,
      });
    });
  });

  describe("given two experiments with runs", () => {
    /** @scenario "Run counts cover the experiments named and no other" */
    it("counts only the one named", async () => {
      const [first, second] = [`experiment-${nanoid()}`, `experiment-${nanoid()}`];
      await seedRun({ experimentId: first, runId: "run-1" });
      await seedRun({ experimentId: second, runId: "run-2" });

      expect(await counts([first, second])).toHaveLength(2);
      expect(await counts([second])).toMatchObject([{ experimentId: second, runs: 1 }]);
    });
  });

  describe("given a run before a moment and one after it", () => {
    /** @scenario "A run's last time is also answered as of a moment" */
    it("answers the last run by that moment beside the last one", async () => {
      const experimentId = `experiment-${nanoid()}`;
      await seedRun({ experimentId, runId: "before" });
      await seedRun({ experimentId, runId: "after", createdAt: AT + 10 * MINUTE });

      expect(await counts([experimentId], AT + MINUTE)).toMatchObject([
        { runs: 2, lastRunAt: AT + 10 * MINUTE, lastRunAtAsOf: AT },
      ]);
      expect(await counts([experimentId], AT - MINUTE)).toMatchObject([{ lastRunAtAsOf: 0 }]);
    });
  });

  describe("given a run written again and merged after it was picked", () => {
    /** @scenario "A run written and merged after it was picked is sized at its later write" */
    it.each([{ merged: true }, { merged: false }])(
      "counts the later targets, merged: $merged",
      async ({ merged }) => {
        const experimentId = `experiment-${nanoid()}`;
        const other = { experimentId, runId: "run-2", targets: [{ id: "a" }] };
        await seedRun({ experimentId, runId: "run-1", targets: [{ id: "a" }] });
        await seedRun(other);
        const runs = await newestRuns([experimentId]);
        const later = [{ id: "a" }, { id: "b" }];
        if (merged) {
          await client.command({
            query: `ALTER TABLE experiment_runs DELETE
              WHERE TenantId = {projectId:String} AND ExperimentId = {experimentId:String}
                AND RunId = 'run-1' SETTINGS mutations_sync = 2`,
            query_params: { projectId, experimentId },
          });
        }
        await seedRun({
          experimentId,
          runId: "run-1",
          updatedAt: AT + MINUTE,
          finishedAt: null,
          targets: later,
        });

        const sizes = await rowsOf(
          repository.findTargetSizes({ projectId, experimentId, runs, timeoutMs: TIMEOUT_MS }),
        );

        expect(sizes).toHaveLength(2);
        expect(sizes).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ runId: "run-1", targets: 2 }),
            expect.objectContaining({ runId: "run-2", targets: 1 }),
          ]),
        );
      },
    );
  });

  describe("given a run created at 0", () => {
    /** @scenario "A run without a creation time is read in a month before its last write" */
    it("counts its results", async () => {
      const experimentId = `experiment-${nanoid()}`;
      await seedRun({ experimentId, runId: "run-1", createdAt: 0, startedAt: AT, updatedAt: AT });
      await seedItems({ experimentId, runId: "run-1", items: [{ row: 0 }, { row: 1 }] });

      expect(await resultSizes(experimentId)).toMatchObject([{ runId: "run-1", rows: 2 }]);
    });
  });

  describe("when nothing is named", () => {
    it("answers nothing without a query", async () => {
      expect(await counts([])).toEqual([]);
      expect(await newestRuns([])).toEqual([]);
      const named = { projectId, experimentId: "none", runs: [], timeoutMs: TIMEOUT_MS };
      expect(await rowsOf(repository.findTargetSizes(named))).toEqual([]);
      expect(await rowsOf(repository.findResultSizes(named))).toEqual([]);
    });
  });
});
