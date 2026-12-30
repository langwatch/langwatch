/**
 * The rule an SDK's `experiment_slug` is resolved through. Pinned behavior: character
 * pre-replacement before slugify, and existing slugs are taken back (not duplicated).
 */
import type { Experiment } from "@langwatch/experiment-contract";
import { describe, expect, it, vi } from "vitest";

import { ExperimentFindOrCreateService } from "../experiment-find-or-create.service.ts";
import type { ExperimentService } from "../experiment.service.ts";

describe("given an SDK naming an experiment by slug", () => {
  describe("when the slug is free", () => {
    it("creates it under the deployment's slug rule", async () => {
      const save = vi.fn(async (input: { requestedSlug: string }) =>
        experimentRow({ slug: input.requestedSlug }),
      );
      const service = ExperimentFindOrCreateService.create(
        experimentService({ findBySlug: async () => null, save }),
      );

      const experiment = await service.resolve({
        projectId: "project-1",
        experimentSlug: "My_Batch:Run?",
        experimentType: "BATCH_EVALUATION_V2",
      });

      expect(experiment.slug).toBe("my-batch-run");
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: "project-1",
          requestedSlug: "my-batch-run",
          slugMode: "exact",
          name: "My_Batch:Run?",
          type: "BATCH_EVALUATION_V2",
          workflowId: null,
          workbenchState: null,
        }),
      );
    });
  });

  describe("when the slug is already taken", () => {
    it("takes the existing experiment back rather than creating a second", async () => {
      const save = vi.fn();
      const existing = experimentRow({ id: "experiment_1", slug: "my-batch-run" });
      const service = ExperimentFindOrCreateService.create(
        experimentService({ findBySlug: async () => existing, save }),
      );

      const experiment = await service.resolve({
        projectId: "project-1",
        experimentSlug: "my_batch_run",
        experimentType: "BATCH_EVALUATION_V2",
      });

      expect(experiment.id).toBe("experiment_1");
      expect(save).not.toHaveBeenCalled();
    });

    it("touches it so the list shows it as recently used", async () => {
      const touch = vi.fn(async () => undefined);
      const existing = experimentRow({ id: "experiment_1", slug: "my-batch-run" });
      const service = ExperimentFindOrCreateService.create(
        experimentService({ findBySlug: async () => existing, touch }),
      );

      await service.resolve({
        projectId: "project-1",
        experimentSlug: "my-batch-run",
        experimentType: "BATCH_EVALUATION_V2",
      });

      expect(touch).toHaveBeenCalledWith({ projectId: "project-1", id: "experiment_1" });
    });
  });

  describe("when a parallel post creates the slug first", () => {
    it("joins the winner and saves its new name under the kept slug", async () => {
      const winner = experimentRow({ id: "experiment_w", slug: "my-batch-run", name: "Old" });
      const save = vi
        .fn()
        .mockRejectedValueOnce(uniqueConflict())
        .mockResolvedValueOnce(experimentRow({ id: "experiment_w", slug: "my-batch-run" }));
      const findBySlug = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(winner);
      const service = ExperimentFindOrCreateService.create(experimentService({ findBySlug, save }));

      const experiment = await service.resolve({
        projectId: "project-1",
        experimentSlug: "my-batch-run",
        experimentType: "BATCH_EVALUATION_V2",
        experimentName: "Nightly sweep",
      });

      expect(experiment.id).toBe("experiment_w");
      expect(save).toHaveBeenLastCalledWith(
        expect.objectContaining({
          id: "experiment_w",
          name: "Nightly sweep",
          requestedSlug: "my-batch-run",
          slugMode: "preserve-existing",
        }),
      );
    });

    it("rethrows the conflict when the re-read finds no winner", async () => {
      const conflict = uniqueConflict();
      const service = ExperimentFindOrCreateService.create(
        experimentService({
          findBySlug: async () => null,
          save: vi.fn().mockRejectedValue(conflict),
        }),
      );

      await expect(
        service.resolve({
          projectId: "project-1",
          experimentSlug: "my-batch-run",
          experimentType: "BATCH_EVALUATION_V2",
        }),
      ).rejects.toBe(conflict);
    });
  });

  describe("when the create fails for another reason", () => {
    it("rethrows it without reading the slug again", async () => {
      const failure = new Error("database unavailable");
      const findBySlug = vi.fn(async () => null);
      const service = ExperimentFindOrCreateService.create(
        experimentService({ findBySlug, save: vi.fn().mockRejectedValue(failure) }),
      );

      await expect(
        service.resolve({
          projectId: "project-1",
          experimentSlug: "my-batch-run",
          experimentType: "BATCH_EVALUATION_V2",
        }),
      ).rejects.toBe(failure);
      expect(findBySlug).toHaveBeenCalledTimes(1);
    });
  });

  describe("when only an id is sent", () => {
    it("reads that experiment instead of demanding a slug", async () => {
      const getById = vi.fn(async () => experimentRow({ id: "experiment_2" }));
      const service = ExperimentFindOrCreateService.create(experimentService({ getById }));

      const experiment = await service.resolve({
        projectId: "project-1",
        experimentId: "experiment_2",
        experimentType: "DSPY",
      });

      expect(experiment.id).toBe("experiment_2");
      expect(getById).toHaveBeenCalledWith({ projectId: "project-1", id: "experiment_2" });
    });
  });

  describe("when neither identifier is sent", () => {
    it("refuses rather than minting an experiment nobody named", async () => {
      const service = ExperimentFindOrCreateService.create(experimentService({}));

      await expect(
        service.resolve({ projectId: "project-1", experimentType: "DSPY" }),
      ).rejects.toMatchObject({ code: "validation_error", httpStatus: 422 });
    });
  });

  describe("when an existing experiment is sent a name", () => {
    it("updates it and PRESERVES the slug already in the customer's URLs", async () => {
      const existing = experimentRow({ id: "experiment_1", slug: "my-batch-run" });
      const save = vi.fn(async () => experimentRow({ id: "experiment_1", slug: "my-batch-run" }));
      const service = ExperimentFindOrCreateService.create(
        experimentService({ findBySlug: async () => existing, save }),
      );

      await service.resolve({
        projectId: "project-1",
        experimentSlug: "my-batch-run",
        experimentType: "BATCH_EVALUATION_V2",
        experimentName: "Nightly sweep",
      });

      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "experiment_1",
          name: "Nightly sweep",
          requestedSlug: "my-batch-run",
          slugMode: "preserve-existing",
        }),
      );
    });
  });

  describe("when an existing experiment is sent only a new workflow", () => {
    it("relinks it and keeps its name and slug", async () => {
      const existing = experimentRow({ id: "experiment_1", slug: "my-batch-run", name: "Kept" });
      const save = vi.fn(async () => existing);
      const service = ExperimentFindOrCreateService.create(
        experimentService({ findBySlug: async () => existing, save }),
      );

      await service.resolve({
        projectId: "project-1",
        experimentSlug: "my-batch-run",
        experimentType: "BATCH_EVALUATION_V2",
        workflowId: "workflow_2",
      });

      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "experiment_1",
          name: "Kept",
          workflowId: "workflow_2",
          requestedSlug: "my-batch-run",
          slugMode: "preserve-existing",
        }),
      );
    });
  });
});

// ---------------------------------------------------------------------------

function experimentRow(overrides: Partial<Experiment> = {}): Experiment {
  return {
    id: "experiment_0",
    name: null,
    type: "BATCH_EVALUATION_V2",
    slug: "experiment-0",
    projectId: "project-1",
    workflowId: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    archivedAt: null,
    workbenchState: null,
    workbenchVersion: 0,
    ...overrides,
  };
}

function uniqueConflict(): Error {
  return Object.assign(new Error("Unique constraint failed"), {
    code: "P2002",
    meta: { target: ["projectId", "slug"] },
  });
}

function experimentService(
  overrides: Partial<Pick<ExperimentService, "getById" | "findBySlug" | "save" | "touch">>,
): Pick<ExperimentService, "getById" | "findBySlug" | "save" | "touch"> {
  return {
    getById: async () => {
      throw new Error("getById is not part of this scenario");
    },
    findBySlug: async () => null,
    save: async () => {
      throw new Error("save is not part of this scenario");
    },
    touch: async () => undefined,
    ...overrides,
  };
}
