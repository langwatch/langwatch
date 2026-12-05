/**
 * @vitest-environment node
 * @see modules/scenario/specs/scenario-run-hooks.feature (Rule: Fixture parameters)
 * @see specs/scenarios/scenario-run-parameters.feature (Rule: Fixture types a connector declares)
 */
import type { AgentApi, AgentOverview, ConnectorFixtureType } from "@langwatch/agent-contract";
import {
  MAX_RUN_PARAMETER_BYTES,
  type ScenarioParameterDefinition,
  type ScenarioVersionDetail,
} from "@langwatch/scenario-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { ScenarioService, type ScenarioServiceOptions } from "../scenario.service.ts";

function serviceWith(
  writes: Partial<ScenarioServiceOptions["repository"]>,
  connectors: { name: string; fixtureTypes: ConnectorFixtureType[] }[] = [],
): ScenarioService {
  return ScenarioService.create({
    repository: createApiFixture<ScenarioServiceOptions["repository"]>({
      // A restore reads the scenario first, to refuse another project's as not found.
      findById: vi.fn().mockResolvedValue({ id: "scenario_1" }),
      ...writes,
    }),
    simulations: {} as ScenarioServiceOptions["simulations"],
    ids: createApiFixture<ScenarioServiceOptions["ids"]>({ next: () => "scenario_1" }),
    testSuiteIds: {} as ScenarioServiceOptions["testSuiteIds"],
    clock: {} as ScenarioServiceOptions["clock"],
    agents: createApiFixture<AgentApi>({
      getAll: async () =>
        connectors.map(
          ({ name, fixtureTypes }) =>
            ({ id: `agent_${name}`, name, type: "connector", fixtureTypes }) as AgentOverview,
        ),
    }),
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
      const create = vi.fn();

      await expect(
        serviceWith({ create }, strict).create({ ...base, parameters: usersWithoutEmail }),
      ).rejects.toMatchObject(refused);
      expect(create).not.toHaveBeenCalled();
    });
  });

  describe("when a scenario is updated with that default", () => {
    /** @scenario "A scenario whose fixture default no declaring connector accepts is refused when saved" */
    it("refuses naming the connector and stores nothing", async () => {
      const update = vi.fn();

      await expect(
        serviceWith({ update }, strict).update({
          id: "scenario_1",
          projectId: "project_1",
          parameters: usersWithoutEmail,
        }),
      ).rejects.toMatchObject(refused);
      expect(update).not.toHaveBeenCalled();
    });
  });

  describe("when a version with that default is restored", () => {
    /** @scenario "A scenario whose fixture default no declaring connector accepts is refused when saved" */
    it("refuses naming the connector and restores nothing", async () => {
      const findVersion = vi.fn().mockResolvedValue(versionWith(usersWithoutEmail));
      const restoreVersion = vi.fn();

      await expect(
        serviceWith({ findVersion, restoreVersion }, strict).restoreVersion(restoreInput),
      ).rejects.toMatchObject(refused);
      expect(restoreVersion).not.toHaveBeenCalled();
    });
  });

  describe("when another connector declaring users accepts the default", () => {
    /** @scenario "A scenario's fixture default is saved when any connector declaring it accepts it" */
    it("stores the scenario", async () => {
      const create = vi.fn().mockImplementation(async (row: unknown) => row);
      const connectors = [...strict, { name: "Loose connector", fixtureTypes: [anyUser] }];

      await serviceWith({ create }, connectors).create({ ...base, parameters: usersWithoutEmail });

      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ parameters: usersWithoutEmail }),
      );
    });
  });

  describe("when the default is for a name no connector declares", () => {
    /** @scenario "A fixture default no connector declares is saved with only the usual checks" */
    it("stores the scenario", async () => {
      const create = vi.fn().mockImplementation(async (row: unknown) => row);
      const parameters = [{ name: "invoices", defaultValue: [{ amount: 3 }] }];

      await serviceWith({ create }, strict).create({ ...base, parameters });

      expect(create).toHaveBeenCalledWith(expect.objectContaining({ parameters }));
    });
  });
});
