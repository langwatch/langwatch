/**
 * @vitest-environment node
 * Object and list parameter values: any JSON, checked only for size and depth, passed on unchanged.
 * @see modules/scenario/specs/scenario-run-hooks.feature (Rule: Object and list parameter values)
 */

import type { ScenarioRunConfig, RunParameterValues } from "@langwatch/scenario-contract";
import { describe, expect, it } from "vitest";

import { resolveRunParameters } from "../features/run/run-parameters.ts";
import {
  MAX_PARAMETER_VALUE_DEPTH,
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

const DEPTH_MESSAGE = "A parameter value nests at most 32 levels of objects and lists";

describe("object and list parameter values", () => {
  describe("given object and list values supplied for a run", () => {
    /** @scenario "A parameter value can be any JSON object or list" */
    it("keeps every value as it was sent", async () => {
      const values = {
        customers: [{ name: "Anna" }],
        project: {},
        ids: [1, 2],
        grid: [[1], [null]],
      };

      const parameters = await resolvedParameters({
        config: declaring("customers", "project", "ids", "grid"),
        values,
      });

      expect(parameters).toEqual(values);
    });

    it("refuses a field named after a reserved name inside a value", () => {
      const value = JSON.parse('{"customers": [{"__proto__": {"admin": true}}]}') as unknown;

      expect(runParameterValuesSchema.validate(value)).toBe(false);
    });
  });

  describe("given a scenario declaring an object default", () => {
    /** @scenario "A scenario carries object and list values as parameter defaults" */
    it("runs with the scenario's own list", async () => {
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

    it("accepts a record under the cap that the old 16 KiB cap refused", () => {
      const customers = Array.from({ length: 8 }, () => ({ notes: "x".repeat(4000) }));

      expect(runParameterValuesSchema.validate({ customers })).toBe(true);
    });
  });

  describe("when the scenario's own defaults pass the size cap", () => {
    /** @scenario "Defaults that pass 64 KiB together refuse the run before it is scheduled" */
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

  describe("when a value nests too deep", () => {
    /** @scenario "A value nested more than 32 levels deep is refused before it is read" */
    it("accepts 32 levels and refuses 33 with the depth message", () => {
      expect(MAX_PARAMETER_VALUE_DEPTH).toBe(32);
      expect(runParameterValuesSchema.validate({ project: nested(32) })).toBe(true);
      expect(runParameterValuesSchema.validate({ customers: [nested(31)] })).toBe(true);

      const parsed = runParameterValuesSchema.safeParse({ project: nested(33) });

      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.map((issue) => issue.message)).toEqual([DEPTH_MESSAGE]);
    });

    it("counts a list as a level", () => {
      expect(runParameterValuesSchema.validate({ customers: [nested(32)] })).toBe(false);
    });

    it("refuses a value thousands of levels deep without overflowing the stack", () => {
      const parsed = runParameterValuesSchema.safeParse({ project: nested(10_000) });

      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.map((issue) => issue.message)).toEqual([DEPTH_MESSAGE]);
    });

    it("refuses a default that nests too deep when the scenario is saved", () => {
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

  describe("when an object is shaped like a link", () => {
    /** @scenario "An object shaped like a link is an ordinary value" */
    it("passes it on unchanged, with nothing it points at", async () => {
      const values = { orders: [{ customerId: { $ref: "customers[1].id" } }] };

      const parameters = await resolvedParameters({ config: declaring("orders"), values });

      expect(parameters).toEqual(values);
    });
  });

  describe("when stored values are read back", () => {
    it("keeps scalars, objects and lists", () => {
      const stored = JSON.stringify({
        loyalty_tier: "gold",
        customers: [{ name: "Anna" }],
        ids: [1, 2],
      });

      expect(parseRunParametersJson(stored)).toEqual({
        loyalty_tier: "gold",
        customers: [{ name: "Anna" }],
        ids: [1, 2],
      });
    });
  });
});
