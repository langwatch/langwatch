/**
 * @vitest-environment node
 * @see modules/scenario/specs/scenario-run-hooks.feature (Rule: Fixture parameters)
 */
import {
  MAX_RUN_PARAMETER_BYTES,
  type ScenarioParameterDefinition,
  type ScenarioVersionDetail,
} from "@langwatch/scenario-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { ScenarioService, type ScenarioServiceOptions } from "../scenario.service.ts";

function serviceWith(writes: Partial<ScenarioServiceOptions["repository"]>): ScenarioService {
  return ScenarioService.create({
    repository: createApiFixture<ScenarioServiceOptions["repository"]>(writes),
    simulations: {} as ScenarioServiceOptions["simulations"],
    ids: createApiFixture<ScenarioServiceOptions["ids"]>({ next: () => "scenario_1" }),
    testSuiteIds: {} as ScenarioServiceOptions["testSuiteIds"],
    clock: {} as ScenarioServiceOptions["clock"],
  });
}

/** Two fixture defaults that each fit the cap alone and pass it together. */
const oversizedDefaults = ["customers", "orders"].map((name) => ({
  name,
  defaultValue: [{ notes: "x".repeat(MAX_RUN_PARAMETER_BYTES / 2) }],
}));

function versionWith(parameters: ScenarioParameterDefinition[]): ScenarioVersionDetail {
  return {
    version: 2,
    authorId: null,
    authorLabel: null,
    changeDescription: null,
    changedFields: ["parameters"],
    createdAt: new Date("2026-01-01T00:00:00Z"),
    isSynthesized: false,
    schemaVersion: 1,
    fields: {
      name: "Refund flow",
      situation: "A customer asks for a refund",
      criteria: [],
      labels: [],
      parameters,
      simulatorModel: null,
      judgeModel: null,
      maxTurns: null,
      minTurns: null,
    },
  };
}

const restoreInput = {
  projectId: "project_1",
  scenarioId: "scenario_1",
  version: 2,
  actor: { userId: "user_1", label: "user" as const },
};

const base = {
  projectId: "project_1",
  testSuiteId: "suite_1",
  name: "Refund flow",
  situation: "A customer asks for a refund",
  criteria: [],
  labels: [],
};

describe("ScenarioService saving fixture defaults", () => {
  describe("when a scenario is created with defaults past 64 KiB together", () => {
    /** @scenario "Fixture defaults that pass 64 KiB together are refused when the scenario is saved" */
    it("refuses with scenario_parameter_values_too_large and stores nothing", async () => {
      const create = vi.fn();
      const update = vi.fn();

      await expect(
        serviceWith({ create, update }).create({ ...base, parameters: oversizedDefaults }),
      ).rejects.toMatchObject({ code: "scenario_parameter_values_too_large" });
      expect(create).not.toHaveBeenCalled();
    });
  });

  describe("when a scenario is updated with defaults past 64 KiB together", () => {
    /** @scenario "Fixture defaults that pass 64 KiB together are refused when the scenario is saved" */
    it("refuses with scenario_parameter_values_too_large and stores nothing", async () => {
      const create = vi.fn();
      const update = vi.fn();

      await expect(
        serviceWith({ create, update }).update({
          id: "scenario_1",
          projectId: "project_1",
          parameters: oversizedDefaults,
        }),
      ).rejects.toMatchObject({ code: "scenario_parameter_values_too_large" });
      expect(update).not.toHaveBeenCalled();
    });
  });

  describe("when the defaults fit the cap", () => {
    it("stores the scenario with them", async () => {
      const create = vi.fn().mockImplementation(async (row: unknown) => row);
      const update = vi.fn();
      const parameters = [{ name: "customers", defaultValue: [{ name: "Anna" }] }];

      await serviceWith({ create, update }).create({ ...base, parameters });

      expect(create).toHaveBeenCalledWith(expect.objectContaining({ parameters }));
    });
  });

  describe("when a version whose defaults pass 64 KiB together is restored", () => {
    /** @scenario "Restoring a version whose fixture defaults pass 64 KiB together is refused" */
    it("refuses with scenario_parameter_values_too_large and stores nothing", async () => {
      const findVersion = vi.fn().mockResolvedValue(versionWith(oversizedDefaults));
      const restoreVersion = vi.fn();

      await expect(
        serviceWith({ findVersion, restoreVersion }).restoreVersion(restoreInput),
      ).rejects.toMatchObject({ code: "scenario_parameter_values_too_large" });
      expect(restoreVersion).not.toHaveBeenCalled();
    });
  });

  describe("when a version whose defaults fit the cap is restored", () => {
    /** @scenario "Restoring a version whose fixture defaults pass 64 KiB together is refused" */
    it("restores it", async () => {
      const parameters = [{ name: "customers", defaultValue: [{ name: "Anna" }] }];
      const findVersion = vi.fn().mockResolvedValue(versionWith(parameters));
      const restoreVersion = vi.fn().mockResolvedValue({ id: "scenario_1" });

      await serviceWith({ findVersion, restoreVersion }).restoreVersion(restoreInput);

      expect(restoreVersion).toHaveBeenCalledWith(restoreInput);
    });
  });
});
