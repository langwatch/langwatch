import type { ExperimentApi, SavedRunRequest } from "@langwatch/experiment-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { LangyUiActionExperimentBackendService } from "../langy-ui-action-experiment-backend.service.ts";

const projection = {
  source: "saved" as const,
  version: 7,
  name: "My experiment",
  activeDatasetId: "dataset_1",
  datasets: [],
  targets: [],
  evaluators: [],
};

describe("LangyUiActionExperimentBackendService.project", () => {
  it.each([true, false])(
    "reads the saved board at its version, dataset rows allowed: %s",
    async (canReadDatasets) => {
      const asked: unknown[] = [];
      const backend = LangyUiActionExperimentBackendService.create({
        experiments: createApiFixture<ExperimentApi>({
          projectSavedWorkbench: async (input) => {
            asked.push(input);
            return projection;
          },
        }),
        projects: createApiFixture<Pick<ProjectApi, "findIdentity">>(),
      });

      const read = await backend.project({
        projectId: "project_1",
        target: "my-experiment",
        payload: { includeResults: false },
        canReadDatasets,
      });

      expect(asked).toStrictEqual([
        {
          projectId: "project_1",
          slug: "my-experiment",
          includeResults: false,
          includeDatasetRows: canReadDatasets,
        },
      ]);
      expect(read.version).toBe(7);
      expect(read.projection).toMatchObject({ name: "My experiment", datasets: [] });
    },
  );

  it("answers an experiment with nothing saved as an empty board rather than refusing", async () => {
    const backend = LangyUiActionExperimentBackendService.create({
      experiments: createApiFixture<ExperimentApi>({
        projectSavedWorkbench: async () => ({ source: "saved", version: 0, state: null }),
      }),
      projects: createApiFixture<Pick<ProjectApi, "findIdentity">>(),
    });

    const read = await backend.project({
      projectId: "project_1",
      target: "fresh",
      payload: {},
      canReadDatasets: false,
    });

    expect(read).toStrictEqual({ version: 0, projection: { source: "saved", state: null } });
  });
});

describe("LangyUiActionExperimentBackendService.startRun", () => {
  async function scopeOf(payload: unknown) {
    const asked: SavedRunRequest[] = [];
    const backend = LangyUiActionExperimentBackendService.create({
      experiments: createApiFixture<ExperimentApi>({
        startSavedRun: async (input) => {
          asked.push(input);
          return { kind: "started", runId: "run_1", status: "running", total: 2 };
        },
      }),
      projects: createApiFixture<Pick<ProjectApi, "findIdentity">>({
        findIdentity: async () => null,
      }),
    });
    await backend.startRun({
      projectId: "project_1",
      target: "my-experiment",
      payload,
      actor: { userId: "user_1", label: "langy" },
    });
    return asked[0]?.scope;
  }

  /** @scenario "A run started with no browser keeps to the columns and rows Langy named" */
  it("runs the columns and rows the payload names", async () => {
    expect(await scopeOf({ targetIds: ["target_b"], rowIndices: [0, 2] })).toStrictEqual({
      type: "target-rows",
      targetIds: ["target_b"],
      rowIndices: [0, 2],
    });
  });

  it("runs the whole workbench when the payload names nothing", async () => {
    expect(await scopeOf({})).toStrictEqual({ type: "full" });
  });
});
