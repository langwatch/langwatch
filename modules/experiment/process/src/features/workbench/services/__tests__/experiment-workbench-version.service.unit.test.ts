import {
  type DatasetApi,
  DatasetPageTooLargeError,
  type DatasetVersion,
} from "@langwatch/dataset-contract";
import type { WorkbenchStateView } from "@langwatch/experiment-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import type { ExperimentService } from "../../../../services/experiment.service.ts";
import { ExperimentWorkbenchVersionService } from "../experiment-workbench-version.service.ts";

const workbench: WorkbenchStateView = {
  experimentId: "experiment_1",
  slug: "my-experiment",
  name: "My experiment",
  state: null,
  version: 3,
  updatedAt: new Date("2026-09-24T10:00:00.000Z"),
};

const actor = { userId: "user_1", label: "user" } as const;

describe("ExperimentWorkbenchVersionService.restoreBySlug", () => {
  it("restores the numbered version of the experiment the slug names", async () => {
    const restored: unknown[] = [];
    const service = ExperimentWorkbenchVersionService.create({
      datasets: createApiFixture<DatasetApi>({}),
      experiments: createApiFixture<ExperimentService>({
        getWorkbenchState: async () => workbench,
        restoreWorkbenchVersion: async (input) => {
          restored.push(input);
          return { experimentId: "experiment_1", slug: "my-experiment", version: 4 };
        },
      }),
      workbenchTargetNames: async () => ({}),
    });

    const answer = await service.restoreBySlug({
      projectId: "project_1",
      slug: "my-experiment",
      version: 2,
      actor,
    });

    expect(answer.version).toBe(4);
    expect(restored).toStrictEqual([
      { projectId: "project_1", id: "experiment_1", version: 2, actor },
    ]);
  });

  /** @scenario "A restore of a version that does not exist reads as not found" */
  it("refuses a path segment that parsed as no version as a version never had", async () => {
    const service = ExperimentWorkbenchVersionService.create({
      datasets: createApiFixture<DatasetApi>({}),
      experiments: createApiFixture<ExperimentService>({
        getWorkbenchState: async () => workbench,
      }),
      workbenchTargetNames: async () => ({}),
    });

    await expect(
      service.restoreBySlug({
        projectId: "project_1",
        slug: "my-experiment",
        version: 0,
        actor,
      }),
    ).rejects.toMatchObject({ code: "experiment_version_not_found" });
  });
});

const VERSION: DatasetVersion = {
  id: "version_2",
  projectId: "project_1",
  datasetId: "saved_1",
  version: 2,
  name: null,
  trigger: "manual",
  contentHash: "hash",
  columnTypes: [],
  rowCount: 12,
  sizeBytes: 100,
  chunkCount: 1,
  restoredFromVersion: null,
  authorId: null,
  authorKind: null,
  pinned: true,
  runCount: 0,
  createdAt: new Date("2026-09-24T10:00:00.000Z"),
};

const savedState: NonNullable<WorkbenchStateView["state"]> = {
  name: "My experiment",
  activeDatasetId: "dataset_1",
  datasets: [
    {
      id: "dataset_1",
      name: "Inline",
      type: "inline",
      columns: [{ id: "input", name: "input", type: "string" }],
      inline: {
        columns: [{ id: "input", name: "input", type: "string" }],
        records: { input: ["hi"] },
      },
    },
  ],
  evaluators: [],
  targets: [],
  results: {
    runId: "run_1",
    targetOutputs: {},
    targetMetadata: {},
    evaluatorResults: {},
    errors: {},
  },
};

describe("ExperimentWorkbenchVersionService.projectSavedBySlug", () => {
  it("projects the saved board with its results and the column names the platform resolved", async () => {
    const named: unknown[] = [];
    const service = ExperimentWorkbenchVersionService.create({
      datasets: createApiFixture<DatasetApi>({}),
      experiments: createApiFixture<ExperimentService>({
        getWorkbenchState: async () => ({ ...workbench, state: savedState }),
      }),
      workbenchTargetNames: async (input) => {
        named.push(input);
        return {};
      },
    });

    const read = await service.projectSavedBySlug({
      projectId: "project_1",
      slug: "my-experiment",
    });

    expect(read).toMatchObject({ source: "saved", version: 3, name: "My experiment" });
    expect(read).toHaveProperty("results");
    expect(named).toStrictEqual([{ projectId: "project_1", targets: [] }]);
  });

  it("leaves the results out when the agent asks for the board alone", async () => {
    const service = ExperimentWorkbenchVersionService.create({
      datasets: createApiFixture<DatasetApi>({}),
      experiments: createApiFixture<ExperimentService>({
        getWorkbenchState: async () => ({ ...workbench, state: savedState }),
      }),
      workbenchTargetNames: async () => ({}),
    });

    const read = await service.projectSavedBySlug({
      projectId: "project_1",
      slug: "my-experiment",
      includeResults: false,
    });

    expect(read).not.toHaveProperty("results");
  });

  it("answers an experiment with nothing saved yet as an empty board", async () => {
    const service = ExperimentWorkbenchVersionService.create({
      datasets: createApiFixture<DatasetApi>({}),
      experiments: createApiFixture<ExperimentService>({
        getWorkbenchState: async () => workbench,
      }),
      workbenchTargetNames: async () => ({}),
    });

    const read = await service.projectSavedBySlug({
      projectId: "project_1",
      slug: "my-experiment",
    });

    expect(read).toStrictEqual({ source: "saved", version: 3, state: null });
  });

  describe("when the board's dataset is a saved one", () => {
    const columns = [{ id: "input", name: "input", type: "string" as const }];
    const onSavedDataset: WorkbenchStateView = {
      ...workbench,
      state: {
        ...savedState,
        datasets: [
          {
            id: "dataset_1",
            name: "Emails",
            type: "saved",
            datasetId: "saved_1",
            columns,
            savedRecords: [{ id: "stale", input: "stale email" }],
            savedRecordsCut: { loadedRows: 1, totalRows: 1 },
          },
        ],
      },
    };
    const recordOf = (row: number) => ({
      id: `record_${row}`,
      datasetId: "saved_1",
      projectId: "project_1",
      entry: { input: `email ${row}` },
      createdAt: new Date("2026-09-24T10:00:00.000Z"),
      updatedAt: new Date("2026-09-24T10:00:00.000Z"),
    });
    const readWith = (listRecords: DatasetApi["listRecords"], includeDatasetRows = true) =>
      ExperimentWorkbenchVersionService.create({
        experiments: createApiFixture<ExperimentService>({
          getWorkbenchState: async () => onSavedDataset,
        }),
        workbenchTargetNames: async () => ({}),
        datasets: createApiFixture<DatasetApi>({ listRecords }),
      }).projectSavedBySlug({ projectId: "project_1", slug: "my-experiment", includeDatasetRows });
    const pageOf = ({ limit, total }: { limit: number; total: number }) => ({
      data: Array.from({ length: limit }, (_, row) => recordOf(row)),
      pagination: { page: 1, limit, total, totalPages: Math.ceil(total / limit) },
    });

    /** @scenario "get-state counts and samples a saved dataset when no browser is attached" */
    it("carries the whole row count and the first three rows", async () => {
      const asked: unknown[] = [];
      const read = await readWith(async (input) => {
        asked.push(input);
        return pageOf({ limit: input.limit ?? 50, total: 5000 });
      });

      expect(asked).toStrictEqual([
        { projectId: "project_1", slugOrId: "saved_1", page: 1, limit: 3 },
      ]);
      expect(read).toMatchObject({
        datasets: [
          {
            rowCount: 5000,
            sampleRows: [{ input: "email 0" }, { input: "email 1" }, { input: "email 2" }],
          },
        ],
      });
    });

    /** @scenario "get-state counts and samples the dataset version a run would read" */
    it("reads the version the board pins, not the current content", async () => {
      const asked: unknown[] = [];
      const [pinnedDataset] = onSavedDataset.state!.datasets;
      const read = await ExperimentWorkbenchVersionService.create({
        experiments: createApiFixture<ExperimentService>({
          getWorkbenchState: async () => ({
            ...onSavedDataset,
            state: { ...savedState, datasets: [{ ...pinnedDataset!, datasetVersion: 2 }] },
          }),
        }),
        workbenchTargetNames: async () => ({}),
        datasets: createApiFixture<DatasetApi>({
          getVersionPage: async (input) => {
            asked.push(input);
            return {
              version: VERSION,
              rows: [{ id: "record_0", entry: { input: "email as pinned" } }],
              pagination: { page: 1, limit: 3, total: 12 },
            };
          },
        }),
      }).projectSavedBySlug({
        projectId: "project_1",
        slug: "my-experiment",
        includeDatasetRows: true,
      });

      expect(asked).toStrictEqual([
        { projectId: "project_1", datasetId: "saved_1", version: 2, page: 1, limit: 3 },
      ]);
      expect(read).toMatchObject({
        datasets: [{ rowCount: 12, sampleRows: [{ input: "email as pinned" }] }],
      });
    });

    it("answers without the rows when the dataset is too slow", async () => {
      vi.useFakeTimers();
      try {
        const reading = readWith(() => new Promise(() => undefined));
        await vi.advanceTimersByTimeAsync(3_000);

        expect(await reading).toMatchObject({
          name: "My experiment",
          datasets: [{ rowsUnavailable: true }],
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it("samples fewer rows when three do not fit one page", async () => {
      const read = await readWith(async ({ page = 1, limit = 50 }) => {
        if (limit > 1) {
          throw new DatasetPageTooLargeError({ maxBytes: 1, page, limit, suggestedLimit: 1 });
        }
        return pageOf({ limit, total: 40 });
      });

      expect(read).toMatchObject({
        datasets: [{ rowCount: 40, sampleRows: [{ input: "email 0" }] }],
      });
    });

    /** @scenario "get-state says when a saved dataset's rows could not be read" */
    it("still answers the board, and says the rows are unavailable", async () => {
      const read = await readWith(async () => {
        throw new Error("the dataset was deleted");
      });

      expect(read).toMatchObject({
        name: "My experiment",
        datasets: [{ rowCount: 0, rowsUnavailable: true, sampleRows: [] }],
      });
    });

    it("reads no row for a caller that may not read datasets", async () => {
      const asked: unknown[] = [];
      const read = await readWith(async (input) => {
        asked.push(input);
        return pageOf({ limit: 3, total: 40 });
      }, false);

      expect(asked).toStrictEqual([]);
      expect(read).toMatchObject({
        datasets: [{ rowCount: 0, rowsUnavailable: true, sampleRows: [] }],
      });
    });
  });
});
