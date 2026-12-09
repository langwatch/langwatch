/**
 * Saving fixture defaults through the service over the memory repository; restores, which need
 * version history, are covered against Postgres in scenario-parameter-definitions.
 * @vitest-environment node
 * @see modules/scenario/specs/scenario-run-hooks.feature (Rule: Fixture parameters)
 * @see specs/scenarios/scenario-run-parameters.feature (Rule: Fixture types a connector declares)
 */
import type { AgentApi, AgentOverview, ConnectorFixtureType } from "@langwatch/agent-contract";
import { MAX_RUN_PARAMETER_BYTES, type SimulationService } from "@langwatch/scenario-contract";
import { frozenAt } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryScenarioRepository } from "../../repositories/memory/memory.scenario.repository.ts";
import { ScenarioService } from "../scenario.service.ts";

function serviceWith(connectors: { name: string; fixtureTypes: ConnectorFixtureType[] }[] = []): {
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
    agents: createApiFixture<AgentApi>({
      getAll: async () =>
        connectors.map(
          ({ name, fixtureTypes }) =>
            ({ id: `agent_${name}`, name, type: "connector", fixtureTypes }) as AgentOverview,
        ),
    }),
  });
  return { service, repository };
}

/** Two fixture defaults that each fit the cap alone and pass it together. */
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

describe("ScenarioService saving fixture defaults", () => {
  describe("when a scenario is created with defaults past 64 KiB together", () => {
    /** @scenario "Fixture defaults that pass 64 KiB together are refused when the scenario is saved" */
    it("refuses with scenario_parameter_values_too_large and stores nothing", async () => {
      const { service, repository } = serviceWith();

      await expect(
        service.create({ ...base, parameters: oversizedDefaults }),
      ).rejects.toMatchObject({ code: "scenario_parameter_values_too_large" });
      await expect(repository.findAll({ projectId })).resolves.toEqual([]);
    });
  });

  describe("when a scenario is updated with defaults past 64 KiB together", () => {
    /** @scenario "Fixture defaults that pass 64 KiB together are refused when the scenario is saved" */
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

const needsEmail: ConnectorFixtureType = {
  name: "users",
  list: true,
  schema: { type: "object", properties: { email: { type: "string" } }, required: ["email"] },
};
const anyUser: ConnectorFixtureType = { name: "users", list: true, schema: { type: "object" } };
const usersWithoutEmail = [{ name: "users", defaultValue: [{ role: "ADMIN" }] }];

describe("ScenarioService saving fixture defaults against the project's connectors", () => {
  const strict = [{ name: "Shop connector", fixtureTypes: [needsEmail] }];
  const refused = {
    code: "scenario_parameter_fixture_schema_invalid",
    meta: { name: "users", path: "users[0].email", targetLabel: "Shop connector" },
  };

  describe("when a scenario is created with a users default no declaring connector accepts", () => {
    /** @scenario "A scenario whose fixture default no declaring connector accepts is refused when saved" */
    it("refuses naming the connector and stores nothing", async () => {
      const { service, repository } = serviceWith(strict);

      await expect(
        service.create({ ...base, parameters: usersWithoutEmail }),
      ).rejects.toMatchObject(refused);
      await expect(repository.findAll({ projectId })).resolves.toEqual([]);
    });
  });

  describe("when a scenario is updated with that default", () => {
    /** @scenario "A scenario whose fixture default no declaring connector accepts is refused when saved" */
    it("refuses naming the connector and keeps the stored defaults", async () => {
      const { service, repository } = serviceWith(strict);
      const { id } = await service.create({ ...base, parameters: fittingDefaults });

      await expect(
        service.update({ id, projectId, parameters: usersWithoutEmail }),
      ).rejects.toMatchObject(refused);
      await expect(repository.findById({ id, projectId })).resolves.toMatchObject({
        parameters: fittingDefaults,
      });
    });
  });

  describe("when another connector declaring users accepts the default", () => {
    /** @scenario "A scenario's fixture default is saved when any connector declaring it accepts it" */
    it("stores the scenario", async () => {
      const connectors = [...strict, { name: "Loose connector", fixtureTypes: [anyUser] }];
      const { service, repository } = serviceWith(connectors);

      const { id } = await service.create({ ...base, parameters: usersWithoutEmail });

      await expect(repository.findById({ id, projectId })).resolves.toMatchObject({
        parameters: usersWithoutEmail,
      });
    });
  });

  describe("when a users default fills past 64 KiB from a connector's defaults", () => {
    /** @scenario "Filled fixture defaults count toward the 64 KiB cap" */
    it("refuses with scenario_parameter_values_too_large and stores nothing", async () => {
      const notedUsers: ConnectorFixtureType = {
        name: "users",
        list: true,
        schema: {
          type: "object",
          properties: { note: { type: "string", default: "x".repeat(40 * 1024) } },
        },
      };
      const { service, repository } = serviceWith([
        { name: "Notes connector", fixtureTypes: [notedUsers] },
      ]);
      const parameters = [{ name: "users", defaultValue: [{}, {}] }];

      await expect(service.create({ ...base, parameters })).rejects.toMatchObject({
        code: "scenario_parameter_values_too_large",
      });
      await expect(repository.findAll({ projectId })).resolves.toEqual([]);
    });
  });

  describe("when the default is for a name no connector declares", () => {
    /** @scenario "A fixture default no connector declares is saved with only the usual checks" */
    it("stores the scenario", async () => {
      const { service, repository } = serviceWith(strict);
      const parameters = [{ name: "invoices", defaultValue: [{ amount: 3 }] }];

      const { id } = await service.create({ ...base, parameters });

      await expect(repository.findById({ id, projectId })).resolves.toMatchObject({ parameters });
    });
  });
});
