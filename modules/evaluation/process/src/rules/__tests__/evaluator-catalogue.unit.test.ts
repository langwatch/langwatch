import { describe, expect, it } from "vitest";

import {
  buildEvaluatorCatalogue,
  evaluatorSettingsJsonSchema,
} from "../evaluator-catalogue.rules.ts";

interface CatalogueEntry {
  name: string;
  settings_json_schema: {
    type?: string;
    properties?: Record<
      string,
      { type?: string; default?: unknown; description?: string; enum?: unknown[] }
    >;
  };
}

describe("the built-in evaluator catalogue", () => {
  describe("given any evaluator's settings", () => {
    it("publishes draft-07 with closed objects, as main's catalogue did", () => {
      expect(evaluatorSettingsJsonSchema("langevals/select_best_compare")).toMatchObject({
        $schema: "http://json-schema.org/draft-07/schema#",
        type: "object",
        additionalProperties: false,
      });
    });
  });

  describe("given an evaluator whose settings carry a default and a description", () => {
    /** @scenario "An evaluator's settings are described field by field" */
    it("names the object's type and every setting, with its default and prose", () => {
      const schema = evaluatorSettingsJsonSchema(
        "langevals/select_best_compare",
      ) as CatalogueEntry["settings_json_schema"];

      expect(schema.type).toBe("object");
      expect(Object.keys(schema.properties ?? {}).toSorted()).toEqual([
        "allow_tie",
        "has_golden_answer",
        "include_metrics",
        "max_tokens",
        "model",
        "prompt",
        "randomize_order",
        "swap_and_reconcile",
        "temperature",
      ]);
      expect(schema.properties?.allow_tie?.default).toBe(true);
      expect(schema.properties?.allow_tie?.description).toEqual(expect.any(String));
    });

    /** @scenario "A setting with a fixed list of choices publishes that list" */
    it("publishes a fixed set of values as an enumeration", () => {
      const schema = evaluatorSettingsJsonSchema(
        "langevals/valid_format",
      ) as CatalogueEntry["settings_json_schema"];

      expect(schema.properties?.format?.type).toBe("string");
      expect(schema.properties?.format?.enum).toEqual(["json", "markdown", "python", "sql"]);
    });
  });

  describe("given an evaluator with no settings", () => {
    /** @scenario "An evaluator that takes no settings still answers a schema" */
    it("describes an object with no settings", () => {
      const schema = evaluatorSettingsJsonSchema(
        "langwatch/api_keys_and_secrets_detection",
      ) as CatalogueEntry["settings_json_schema"];

      expect(schema.type).toBe("object");
      expect(schema.properties ?? {}).toEqual({});
    });
  });

  describe("when the whole catalogue is built", () => {
    /** @scenario "The catalogue leaves the documentation examples out" */
    it("lists the shipped evaluators and none of the documentation examples", () => {
      const catalogue = buildEvaluatorCatalogue() as Record<string, CatalogueEntry>;

      expect(Object.keys(catalogue).length).toBeGreaterThan(0);
      expect(Object.keys(catalogue).filter((key) => key.startsWith("example/"))).toEqual([]);
      expect(
        catalogue["langevals/select_best_compare"]?.settings_json_schema.properties,
      ).toBeDefined();
    });
  });
});
