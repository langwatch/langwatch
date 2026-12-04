/**
 * @vitest-environment node
 * Fixture parameters: entity objects keyed by entity type, linked with explicit `{"$ref"}`
 * objects. LangWatch validates them and passes them through; the connector's setup resolves refs.
 * @see modules/scenario/specs/scenario-run-hooks.feature (Rule: Fixture parameters)
 */

import type { ScenarioRunConfig, RunParameterValues } from "@langwatch/scenario-contract";
import { describe, expect, it } from "vitest";

import { resolveRunParameters } from "../features/run/run-parameters.ts";
import { ScenarioParameterFixtureInvalidError } from "../features/run/scenario-run-parameter.error.ts";
import {
  MAX_FIXTURE_DEPTH,
  MAX_RUN_PARAMETER_BYTES,
  parseRunParametersJson,
  runParameterValuesSchema,
  scenarioParameterDefinitionsSchema,
} from "../scenario.parameters.ts";

function scenario(parameters: ScenarioRunConfig["parameters"]): ScenarioRunConfig {
  return {
    id: "scen_1",
    name: "Refund flow",
    version: 1,
    situation: "A customer asks for a refund",
    criteria: ["Answers the question"],
    parameters,
  };
}

/** A scenario declaring each name with no default, so the run may supply it. */
function declaring(...names: string[]): ScenarioRunConfig {
  return scenario(names.map((name) => ({ name })));
}

async function resolvedParameters({
  config,
  values,
}: {
  config: ScenarioRunConfig;
  values?: RunParameterValues;
}) {
  const resolved = await resolveRunParameters({
    scenarios: [config],
    ...(values ? { values } : {}),
  });
  return resolved.get(config.id)?.parameters;
}

/** An object `levels` deep: `{"a": {"a": ... {}}}`, the outer object counted as one. */
function nested(levels: number): Record<string, unknown> {
  let value: Record<string, unknown> = {};
  for (let level = 1; level < levels; level++) value = { a: value };
  return value;
}

const DEPTH_MESSAGE = "A fixture nests at most 32 levels of objects and lists";

describe("fixture parameters", () => {
  describe("given fixture values supplied for a run", () => {
    /** @scenario "A parameter value can be a fixture: one entity object or a list of them" */
    it("keeps an entity list and a single entity object as they were sent", async () => {
      const values = {
        customers: [{ name: "Anna", loyalty_tier: "gold" }],
        project: {},
      };

      const parameters = await resolvedParameters({
        config: declaring("customers", "project"),
        values,
      });

      expect(parameters).toEqual(values);
    });
  });

  describe("given a scenario declaring a fixture default", () => {
    /** @scenario "A scenario carries its own fixtures as parameter defaults" */
    it("runs with the scenario's own fixtures", async () => {
      const config = scenario([{ name: "customers", defaultValue: [{ name: "Anna" }] }]);

      expect(scenarioParameterDefinitionsSchema.validate(config.parameters)).toBe(true);
      expect(await resolvedParameters({ config })).toEqual({ customers: [{ name: "Anna" }] });
    });
  });

  describe("given a scalar parameter", () => {
    /** @scenario "A scalar parameter still runs as before" */
    it("runs with its scalar default", async () => {
      const config = scenario([{ name: "loyalty_tier", defaultValue: "gold" }]);

      expect(await resolvedParameters({ config })).toEqual({ loyalty_tier: "gold" });
    });
  });

  describe("when a fixture value is not entities", () => {
    /** @scenario "A fixture value that is not entities is refused before the run is scheduled" */
    it.each([[[1, 2]], [["Anna"]], [[[{ name: "Anna" }]]], [[null]]])(
      "refuses customers = %j",
      (value) => {
        expect(runParameterValuesSchema.validate({ customers: value })).toBe(false);
      },
    );
  });

  describe("when all values together pass the size cap", () => {
    /** @scenario "All parameter values together are capped at 64 KiB" */
    it("caps the record at 64 KiB and refuses a larger one", () => {
      expect(MAX_RUN_PARAMETER_BYTES).toBe(65_536);
      const notes = "x".repeat(4000);
      const customers = Array.from({ length: 17 }, () => ({ notes }));

      const parsed = runParameterValuesSchema.safeParse({ customers });

      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.map((issue) => issue.message)).toContain(
        "Parameter values are limited to 65536 bytes in total",
      );
    });

    it("accepts a fixture record under the cap that the old 16 KiB cap refused", () => {
      const customers = Array.from({ length: 8 }, () => ({ notes: "x".repeat(4000) }));

      expect(runParameterValuesSchema.validate({ customers })).toBe(true);
    });
  });

  describe("when the scenario's own fixture defaults pass the size cap", () => {
    /** @scenario "Fixture defaults that pass 64 KiB together refuse the run before it is scheduled" */
    it("refuses the run with the merged size before resolving anything further", async () => {
      const customers = Array.from({ length: 17 }, () => ({ notes: "x".repeat(4000) }));
      const config = scenario([{ name: "customers", defaultValue: customers }]);

      const failure = await resolvedParameters({ config }).catch((error: unknown) => error);

      expect(failure).toMatchObject({
        code: "scenario_parameter_values_too_large",
        meta: { limit: MAX_RUN_PARAMETER_BYTES },
      });
    });

    it("refuses supplied values that only pass the cap once the defaults are merged in", async () => {
      const notes = "x".repeat(4000);
      const config = scenario([
        { name: "customers", defaultValue: Array.from({ length: 9 }, () => ({ notes })) },
        { name: "orders" },
      ]);
      const values = { orders: Array.from({ length: 9 }, () => ({ notes })) };

      expect(runParameterValuesSchema.validate(values)).toBe(true);
      await expect(resolvedParameters({ config, values })).rejects.toMatchObject({
        code: "scenario_parameter_values_too_large",
      });
    });
  });

  describe("when a fixture nests too deep", () => {
    /** @scenario "A fixture nested more than 32 levels deep is refused before it is read" */
    it("accepts 32 levels and refuses 33 with the depth message", () => {
      expect(MAX_FIXTURE_DEPTH).toBe(32);
      expect(runParameterValuesSchema.validate({ project: nested(32) })).toBe(true);
      expect(runParameterValuesSchema.validate({ customers: [nested(31)] })).toBe(true);

      const parsed = runParameterValuesSchema.safeParse({ project: nested(33) });

      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.map((issue) => issue.message)).toEqual([DEPTH_MESSAGE]);
    });

    it("counts a list as a level", () => {
      expect(runParameterValuesSchema.validate({ customers: [nested(32)] })).toBe(false);
    });

    it("refuses a fixture thousands of levels deep without overflowing the stack", () => {
      const parsed = runParameterValuesSchema.safeParse({ project: nested(10_000) });

      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.map((issue) => issue.message)).toEqual([DEPTH_MESSAGE]);
    });

    it("refuses a fixture default that nests too deep when the scenario is saved", () => {
      const parsed = scenarioParameterDefinitionsSchema.safeParse([
        { name: "project", defaultValue: nested(10_000) },
      ]);

      expect(parsed.success).toBe(false);
    });

    it("drops a stored value that nests too deep when the run is read back", () => {
      const stored = `{"tier":"gold","project":${'{"a":'.repeat(9_999)}{}${"}".repeat(9_999)}}`;

      expect(parseRunParametersJson(stored)).toEqual({ tier: "gold" });
    });
  });

  describe("when a $ref is malformed", () => {
    /** @scenario "A $ref must be exactly one path to a field of an entity" */
    it.each([
      [{ $ref: "customers[0]" }],
      [{ $ref: "customers[-1].id" }],
      [{ $ref: "customers[0].id.extra" }],
      [{ $ref: 3 }],
      [{ $ref: "customers[0].id", note: "x" }],
    ])("refuses the reference %j", (ref) => {
      const parsed = runParameterValuesSchema.safeParse({
        customers: [{ name: "Anna" }],
        orders: [{ customerId: ref }],
      });

      expect(parsed.success).toBe(false);
    });

    it("refuses a malformed $ref nested deep inside an entity", () => {
      const parsed = runParameterValuesSchema.safeParse({
        orders: [{ shipping: { lines: [{ customerId: { $ref: "customers" } }] } }],
      });

      expect(parsed.success).toBe(false);
    });

    it("refuses a malformed $ref in a declared default", () => {
      const parsed = scenarioParameterDefinitionsSchema.safeParse([
        { name: "orders", defaultValue: [{ customerId: { $ref: "customers[0]" } }] },
      ]);

      expect(parsed.success).toBe(false);
    });
  });

  describe("when a bare string looks like a path", () => {
    /** @scenario "A bare string that looks like a path is a plain value, not a reference" */
    it("passes it on as text", async () => {
      const values = { customers: [{ name: "Anna" }], orders: [{ customerId: "customers[0].id" }] };

      const parameters = await resolvedParameters({
        config: declaring("customers", "orders"),
        values,
      });

      expect(parameters?.orders).toEqual([{ customerId: "customers[0].id" }]);
    });
  });

  describe("when a $ref points at an earlier entity", () => {
    /** @scenario "A $ref to an earlier entity is passed through unresolved" */
    it("passes the reference through unresolved", async () => {
      const values = {
        customers: [{ name: "Anna" }],
        orders: [{ customerId: { $ref: "customers[0].id" } }],
      };

      const parameters = await resolvedParameters({
        config: declaring("customers", "orders"),
        values,
      });

      expect(parameters?.orders).toEqual([{ customerId: { $ref: "customers[0].id" } }]);
    });

    /** @scenario "A $ref may point at an earlier item of the same list" */
    it("accepts a reference to an earlier item of the same list", async () => {
      const values: RunParameterValues = {
        customers: [{ name: "Anna" }, { referredBy: { $ref: "customers[0].id" } }],
      };

      await expect(resolvedParameters({ config: declaring("customers"), values })).resolves.toEqual(
        values,
      );
    });

    /** @scenario "A $ref to a single-object fixture names no index" */
    it("accepts a reference to a single-object fixture without an index", async () => {
      const values = { project: {}, users: [{ projectId: { $ref: "project.id" } }] };

      await expect(
        resolvedParameters({ config: declaring("project", "users"), values }),
      ).resolves.toEqual(values);
    });

    it("reads the dependency order from the scenario's declarations, not the supplied order", async () => {
      const values = {
        orders: [{ customerId: { $ref: "customers[0].id" } }],
        customers: [{ name: "Anna" }],
      };

      const parameters = await resolvedParameters({
        config: declaring("customers", "orders"),
        values,
      });

      expect(Object.keys(parameters ?? {})).toEqual(["customers", "orders"]);
    });
  });

  describe("when a $ref does not point at an earlier entity", () => {
    /** @scenario "A $ref that does not point at an earlier entity refuses the run" */
    it.each([
      ["customers[1].id"],
      ["orders[0].id"],
      ["refunds[0].id"],
      ["customers.id"],
      ["loyalty_tier.id"],
    ])("refuses the run for %s", async (path) => {
      const config = scenario([
        { name: "loyalty_tier", defaultValue: "gold" },
        { name: "customers", defaultValue: [{ name: "Anna" }] },
        { name: "orders", defaultValue: [{ customerId: { $ref: path } }] },
      ]);

      const failure = await resolvedParameters({ config }).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(ScenarioParameterFixtureInvalidError);
      expect(failure).toMatchObject({
        code: "scenario_parameter_fixture_invalid",
        meta: { name: "orders", ref: path },
      });
    });

    /** @scenario "A $ref to an entity that comes later refuses the run" */
    it("refuses a reference to an entity declared later", async () => {
      const config = scenario([
        { name: "orders", defaultValue: [{ customerId: { $ref: "customers[0].id" } }] },
        { name: "customers", defaultValue: [{ name: "Anna" }] },
      ]);

      await expect(resolvedParameters({ config })).rejects.toBeInstanceOf(
        ScenarioParameterFixtureInvalidError,
      );
    });
  });

  describe("when stored fixture values are read back", () => {
    it("keeps fixtures and scalars and drops what is neither", () => {
      const stored = JSON.stringify({
        loyalty_tier: "gold",
        customers: [{ name: "Anna" }],
        broken: [1, 2],
      });

      expect(parseRunParametersJson(stored)).toEqual({
        loyalty_tier: "gold",
        customers: [{ name: "Anna" }],
      });
    });
  });
});
