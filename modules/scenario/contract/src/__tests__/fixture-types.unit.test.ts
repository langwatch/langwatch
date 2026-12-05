/**
 * Fixture types a connector declares: each schema's defaults fill what a scenario's fixture
 * leaves out, and a fixture that breaks the schema refuses the run at its path.
 * @vitest-environment node
 * @see specs/scenarios/scenario-run-parameters.feature (Rule: Fixture types a connector declares)
 */

import type { ConnectorFixtureType } from "@langwatch/agent-contract";
import { describe, expect, it } from "vitest";

import { resolveRunParameters } from "../features/run/run-parameters.ts";
import type {
  FixtureField,
  RunParameterValues,
  ScenarioParameterDefinition,
} from "../scenario.parameters.ts";
import type { ScenarioRunConfig } from "../scenario.ts";

const usersType: ConnectorFixtureType = {
  name: "users",
  list: true,
  schema: {
    type: "object",
    properties: {
      email: { type: "string" },
      name: { type: "string" },
      role: { type: "string", enum: ["ADMIN", "MEMBER"], default: "MEMBER" },
    },
    required: ["email"],
  },
};
const projectType: ConnectorFixtureType = {
  name: "project",
  list: false,
  schema: {
    type: "object",
    properties: { plan: { type: "string", default: "free" } },
    required: ["plan"],
  },
};
const ordersType: ConnectorFixtureType = {
  name: "orders",
  list: true,
  schema: {
    type: "object",
    properties: {
      customer: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
      status: { type: "string", default: "open" },
    },
  },
};

async function resolved({
  fixtureTypes,
  values,
  parameters = [],
}: {
  fixtureTypes: ConnectorFixtureType[];
  values?: RunParameterValues;
  parameters?: ScenarioParameterDefinition[];
}) {
  const config: ScenarioRunConfig = {
    id: "scen_1",
    name: "Refund flow",
    version: 1,
    situation: "A customer asks for a refund",
    criteria: ["Answers the question"],
    parameters,
  };
  const byScenario = await resolveRunParameters({
    scenarios: [config],
    targetFixtureTypes: fixtureTypes,
    targetLabel: "Shop connector",
    ...(values ? { values } : {}),
  });
  return byScenario.get(config.id)?.parameters;
}

const anna = { email: "anna@shop.test" };

describe("fixture types a connector declares", () => {
  describe("given a users type whose role defaults to MEMBER", () => {
    /** @scenario "A fixture field the scenario leaves out takes the default the connector's schema gives it" */
    it("fills the role a user leaves out and keeps the one a user sets", async () => {
      const parameters = await resolved({
        fixtureTypes: [usersType],
        values: { users: [anna, { email: "ben@shop.test", role: "ADMIN" }] },
      });

      expect(parameters).toEqual({
        users: [
          { email: "anna@shop.test", role: "MEMBER" },
          { email: "ben@shop.test", role: "ADMIN" },
        ],
      });
    });

    /** @scenario "A fixture that breaks its connector's schema refuses the run with the path" */
    it("refuses a role outside the enum at its path, naming the connector", async () => {
      await expect(
        resolved({
          fixtureTypes: [usersType],
          values: { users: [anna, { email: "ben@shop.test", role: "OWNER" }] },
        }),
      ).rejects.toMatchObject({
        code: "scenario_parameter_fixture_schema_invalid",
        meta: { name: "users", path: "users[1].role", targetLabel: "Shop connector" },
      });
    });

    /** @scenario "A required field with no default that the scenario leaves out refuses the run with its path" */
    it("refuses a user without the required email at its path", async () => {
      await expect(
        resolved({ fixtureTypes: [usersType], values: { users: [{ name: "Anna" }] } }),
      ).rejects.toMatchObject({
        code: "scenario_parameter_fixture_schema_invalid",
        meta: { path: "users[0].email" },
      });
    });

    /** @scenario "A field the scenario leaves out with no default reaches setup absent" */
    it("leaves a name with no default absent, for setup to generate", async () => {
      const parameters = await resolved({ fixtureTypes: [usersType], values: { users: [anna] } });

      const [user] = (parameters?.users ?? []) as Record<string, unknown>[];
      expect(Object.keys(user ?? {})).toEqual(["email", "role"]);
    });

    /** @scenario "Fields a declared entity's schema does not list reach setup untouched" */
    it("keeps a field the schema does not list", async () => {
      const parameters = await resolved({
        fixtureTypes: [usersType],
        values: { users: [{ ...anna, nickname: "annie" }] },
      });

      expect(parameters?.users).toEqual([{ ...anna, nickname: "annie", role: "MEMBER" }]);
    });
  });

  describe("given a list type and a single type", () => {
    /** @scenario "A list fixture type takes a list of objects and a single type one object" */
    it.each([
      ["users set to one object", { users: anna }, "users"],
      ["project set to a list", { project: [{}] }, "project"],
      ["a user that is a string", { users: ["anna"] }, "users[0]"],
    ])("refuses %s at that fixture", async (_case, values, path) => {
      // wrong-typed input: a list of strings is no fixture type, and the refusal is under test
      await expect(
        resolved({
          fixtureTypes: [usersType, projectType],
          values: values as unknown as RunParameterValues,
        }),
      ).rejects.toMatchObject({
        code: "scenario_parameter_fixture_schema_invalid",
        meta: { path },
      });
    });
  });

  describe("given an orders type whose customer is an object with a required id", () => {
    /** @scenario "A $ref passes in place of any field of a declared fixture" */
    it("passes the $ref unchanged with nothing filled inside it", async () => {
      const customer = { $ref: "users[0].id" };
      const parameters = await resolved({
        fixtureTypes: [usersType, ordersType],
        values: { users: [anna], orders: [{ customer }] },
      });

      expect(parameters?.orders).toEqual([{ customer, status: "open" }]);
    });
  });

  describe("given a project type whose required plan defaults to free", () => {
    /** @scenario "A required field with a default is satisfied when the scenario leaves it out" */
    it("fills the plan into an empty project", async () => {
      const parameters = await resolved({ fixtureTypes: [projectType], values: { project: {} } });

      expect(parameters).toEqual({ project: { plan: "free" } });
    });
  });

  describe("given declared types the run sets only some of", () => {
    /** @scenario "A declared fixture type the run does not set adds nothing" */
    it("adds no fixture for a type the run leaves out", async () => {
      const parameters = await resolved({
        fixtureTypes: [usersType, projectType],
        values: { users: [anna] },
      });

      expect(Object.keys(parameters ?? {})).toEqual(["users"]);
    });
  });

  describe("given a fixture name only the scenario declares", () => {
    /** @scenario "A fixture name the connector does not declare reaches setup untouched" */
    it("passes the scenario's invoices through exactly", async () => {
      const invoices = [{ amount: 3 }];
      const parameters = await resolved({
        fixtureTypes: [usersType],
        parameters: [{ name: "invoices", defaultValue: invoices }],
      });

      expect(parameters).toEqual({ invoices });
    });
  });

  describe("given a connector declaring no fixture types", () => {
    /** @scenario "A connector with no fixture types leaves fixtures untouched" */
    it("passes the scenario's users through exactly", async () => {
      const parameters = await resolved({
        fixtureTypes: [],
        parameters: [{ name: "users", defaultValue: [anna] }],
      });

      expect(parameters).toEqual({ users: [anna] });
    });
  });

  describe("given types declared in another order than the scenario's", () => {
    /** @scenario "Declared fixture types reach setup in the order the connector declares them" */
    it("hands setup the connector's order", async () => {
      const parameters = await resolved({
        fixtureTypes: [projectType, usersType, ordersType],
        parameters: [
          { name: "orders", defaultValue: [{ customer: { $ref: "users[0].id" } }] },
          { name: "users", defaultValue: [anna] },
          { name: "project", defaultValue: {} },
        ],
      });

      expect(Object.keys(parameters ?? {})).toEqual(["project", "users", "orders"]);
    });
  });

  describe("given a type whose filled default passes the cap", () => {
    const notedUsers: ConnectorFixtureType = {
      name: "users",
      list: true,
      schema: {
        type: "object",
        properties: { note: { type: "string", default: "x".repeat(40 * 1024) } },
      },
    };

    /** @scenario "Filled fixture defaults count toward the 64 KiB cap" */
    it("refuses the run once the defaults are filled", async () => {
      await expect(
        resolved({ fixtureTypes: [notedUsers], values: { users: [{}, {}] } }),
      ).rejects.toMatchObject({ code: "scenario_parameter_values_too_large" });
    });

    /** @scenario "Filled fixture defaults count toward the 64 KiB cap" */
    it("refuses a run past the cap whose defaults fit the fill's budget", async () => {
      // One user brings its own 30 KiB note, so one 40 KiB default fills: within the fill's own
      // 64 KiB budget, past the run's cap.
      const users: Record<string, FixtureField>[] = [{ note: "y".repeat(30 * 1024) }, {}];

      await expect(
        resolved({ fixtureTypes: [notedUsers], values: { users } }),
      ).rejects.toMatchObject({ code: "scenario_parameter_values_too_large" });
    });
  });
});
