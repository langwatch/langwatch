/**
 * @vitest-environment node
 * @see modules/scenario/specs/scenario-run-hooks.feature (Rule: Fixture parameters)
 */
import { MAX_RUN_PARAMETER_BYTES } from "@langwatch/scenario-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { ScenarioService, type ScenarioServiceOptions } from "../scenario.service.ts";

function serviceWith(
  writes: Pick<ScenarioServiceOptions["repository"], "create" | "update">,
): ScenarioService {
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
});
