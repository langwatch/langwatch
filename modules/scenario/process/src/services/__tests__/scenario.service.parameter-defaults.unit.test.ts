/**
 * Saving object and list defaults through the service over the memory repository; restores, which
 * need version history, are covered against Postgres in scenario-parameter-definitions.
 * @vitest-environment node
 * @see modules/scenario/specs/scenario-run-hooks.feature (Rule: Object and list parameter values)
 * @see specs/scenarios/scenario-run-parameters.feature
 */
import { MAX_RUN_PARAMETER_BYTES, type SimulationService } from "@langwatch/scenario-contract";
import { frozenAt } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryScenarioRepository } from "../../repositories/memory/memory.scenario.repository.ts";
import { ScenarioService } from "../scenario.service.ts";

function serviceWith(): {
  service: ScenarioService;
  repository: MemoryScenarioRepository;
} {
  const repository = MemoryScenarioRepository.create();
  let next = 0;
  const service = ScenarioService.create({
    repository,
    simulations: createApiFixture<SimulationService>(),
    ids: { next: () => `scenario_${++next}` },
    testSuiteIds: { next: () => `suite_${++next}` },
    clock: frozenAt("2026-01-01T00:00:00.000Z"),
  });
  return { service, repository };
}

/** Two list defaults that each fit the cap alone and pass it together. */
const oversizedDefaults = ["customers", "orders"].map((name) => ({
  name,
  defaultValue: [{ notes: "x".repeat(MAX_RUN_PARAMETER_BYTES / 2) }],
}));
const fittingDefaults = [{ name: "customers", defaultValue: [{ name: "Anna" }] }];

const projectId = "project_1";
const base = {
  projectId,
  name: "Refund flow",
  situation: "A customer asks for a refund",
  criteria: [],
  labels: [],
};

describe("ScenarioService saving object and list defaults", () => {
  describe("when a scenario is created with defaults past 64 KiB together", () => {
    /** @scenario "Defaults that pass 64 KiB together are refused when the scenario is saved" */
    it("refuses with scenario_parameter_values_too_large and stores nothing", async () => {
      const { service, repository } = serviceWith();

      await expect(
        service.create({ ...base, parameters: oversizedDefaults }),
      ).rejects.toMatchObject({ code: "scenario_parameter_values_too_large" });
      await expect(repository.findAll({ projectId })).resolves.toEqual([]);
    });
  });

  describe("when a scenario is updated with defaults past 64 KiB together", () => {
    /** @scenario "Defaults that pass 64 KiB together are refused when the scenario is saved" */
    it("refuses with scenario_parameter_values_too_large and keeps the stored defaults", async () => {
      const { service, repository } = serviceWith();
      const { id } = await service.create({ ...base, parameters: fittingDefaults });

      await expect(
        service.update({ id, projectId, parameters: oversizedDefaults }),
      ).rejects.toMatchObject({ code: "scenario_parameter_values_too_large" });
      await expect(repository.findById({ id, projectId })).resolves.toMatchObject({
        parameters: fittingDefaults,
      });
    });
  });

  describe("when the defaults fit the cap", () => {
    it("stores the scenario with them", async () => {
      const { service, repository } = serviceWith();

      const { id } = await service.create({ ...base, parameters: fittingDefaults });

      await expect(repository.findById({ id, projectId })).resolves.toMatchObject({
        parameters: fittingDefaults,
      });
    });
  });
});

const usersWithoutEmail = [{ name: "users", defaultValue: [{ role: "ADMIN" }] }];

describe("ScenarioService saving an object default a stored fixture type would have refused", () => {
  describe("when a scenario is created and then updated with it", () => {
    /** @scenario "A scenario's object default is saved without reading the project's agents" */
    it("stores it both times", async () => {
      const { service, repository } = serviceWith();

      const { id } = await service.create({ ...base, parameters: fittingDefaults });
      await service.update({ id, projectId, parameters: usersWithoutEmail });

      await expect(repository.findById({ id, projectId })).resolves.toMatchObject({
        parameters: usersWithoutEmail,
      });
    });
  });
});
