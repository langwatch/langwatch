/**
 * The SDK's JSON Schema, normalized into parameter definitions.
 *
 * @see specs/agents/connected-agents.feature
 */
import {
  MAX_PARAMETER_DESCRIPTION_LENGTH,
  MAX_PARAMETER_VALUE_LENGTH,
} from "@langwatch/scenario-contract";
import { describe, expect, it } from "vitest";

import { normalizeParameterSchema } from "../connected-agent-parameter-spec.rules.ts";

function isWellFormed(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try {
    encodeURIComponent(value);
    return true;
  } catch {
    return false;
  }
}

describe("normalizeParameterSchema", () => {
  describe("when the schema declares scalar properties", () => {
    /** @scenario "A JSON Schema object becomes parameter definitions" */
    it("reads the type, the options, the default and the required flag", () => {
      const { parameters, notes } = normalizeParameterSchema({
        type: "object",
        properties: {
          model: {
            type: "string",
            enum: ["gpt-5-mini", "gpt-5"],
            description: "The model",
          },
          temperature: { type: "number", default: 0.2 },
          verbose: { type: "boolean" },
        },
        required: ["model"],
      });

      expect(notes).toEqual([]);
      expect(parameters).toEqual([
        {
          name: "model",
          type: "string",
          description: "The model",
          options: ["gpt-5-mini", "gpt-5"],
          required: true,
        },
        { name: "temperature", type: "number", defaultValue: 0.2 },
        { name: "verbose", type: "boolean" },
      ]);
    });

    it("reads an integer as a number and an optional as its type", () => {
      const { parameters } = normalizeParameterSchema({
        properties: {
          retries: { type: "integer", default: 3 },
          region: { type: ["string", "null"] },
        },
      });
      expect(parameters).toEqual([
        { name: "retries", type: "number", defaultValue: 3 },
        { name: "region", type: "string" },
      ]);
    });
  });

  describe("when a property has an unsupported type", () => {
    /** @scenario "An unsupported property type is downgraded to text with a note" */
    it("presents it as a string and says so", () => {
      const { parameters, notes } = normalizeParameterSchema({
        properties: { filters: { type: ["string", "number"] } },
      });
      expect(parameters).toEqual([{ name: "filters", type: "string" }]);
      expect(notes).toEqual([
        '"filters": the type "string | number" is not supported and is presented as text',
      ]);
    });
  });

  describe("when a property takes an object, a list or a model", () => {
    /** @scenario "A registered object, list or model parameter declares an untyped parameter" */
    it("declares each untyped, with its object or list default", () => {
      const { parameters, notes } = normalizeParameterSchema({
        properties: {
          customers: { type: "array", items: { $ref: "#/$defs/Customer" } },
          project: { type: ["object", "null"], default: {}, description: "The project" },
          order: { $ref: "#/$defs/Order" },
          account: { default: { id: "x" } },
        },
        required: ["customers"],
        $defs: { Customer: { type: "object" }, Order: { type: "object" } },
      });

      expect(notes).toEqual([]);
      expect(parameters).toEqual([
        { name: "customers", required: true },
        { name: "project", description: "The project", defaultValue: {} },
        { name: "order" },
        { name: "account", defaultValue: { id: "x" } },
      ]);
    });

    /** @scenario "A registered object or list default reaches the agent drawer" */
    it("keeps an object and a list default, and a required one stays optional", () => {
      const { parameters } = normalizeParameterSchema({
        properties: {
          order: { type: "object", default: { order_id: "A-1042", items: [1, 2] } },
          tags: { type: "array", items: { type: "string" }, default: ["refund"] },
        },
        required: ["order"],
      });

      expect(parameters).toEqual([
        { name: "order", defaultValue: { order_id: "A-1042", items: [1, 2] } },
        { name: "tags", defaultValue: ["refund"] },
      ]);
    });

    it("drops a default the value limits refuse, with a note", () => {
      const { parameters, notes } = normalizeParameterSchema({
        properties: { order: { type: "object", default: { constructor: 1 } } },
      });

      expect(parameters).toEqual([{ name: "order" }]);
      expect(notes).toEqual([
        '"order": the default was dropped, it is not a JSON value a run can carry',
      ]);
    });
  });

  describe("when a name breaks the grammar", () => {
    /** @scenario "A parameter name outside the grammar is refused" */
    it("refuses with agent_parameter_invalid", () => {
      expect(() =>
        normalizeParameterSchema({
          properties: { "my-model": { type: "string" } },
        }),
      ).toThrow(expect.objectContaining({ code: "agent_parameter_invalid" }));
    });
  });

  describe("when more than twenty properties are declared", () => {
    /** @scenario "More than twenty parameters are refused" */
    it("refuses with agent_parameter_invalid", () => {
      const properties = Object.fromEntries(
        Array.from({ length: 21 }, (_, index) => [`param_${index}`, { type: "string" }]),
      );
      expect(() => normalizeParameterSchema({ properties })).toThrow(
        expect.objectContaining({ code: "agent_parameter_invalid" }),
      );
      expect(
        normalizeParameterSchema({
          properties: Object.fromEntries(Object.entries(properties).slice(0, 20)),
        }).parameters,
      ).toHaveLength(20);
    });
  });

  describe("when an enum holds more than fifty values", () => {
    /** @scenario "More than fifty options are cut to fifty with a note" */
    it("keeps the first fifty and says so", () => {
      const { parameters, notes } = normalizeParameterSchema({
        properties: {
          voice: {
            type: "string",
            enum: Array.from({ length: 60 }, (_, index) => `voice_${index}`),
          },
        },
      });
      expect(parameters[0]?.options).toHaveLength(50);
      expect(notes).toEqual(['"voice": the option list was cut to the first 50 of 60 values']);
    });
  });

  describe("when a property is named after a turn field", () => {
    /** @scenario "A turn field name is never a parameter" */
    it("refuses with agent_parameter_invalid", () => {
      for (const name of ["messages", "thread_id", "session", "new_messages"]) {
        expect(() =>
          normalizeParameterSchema({
            properties: { [name]: { type: "string" } },
          }),
        ).toThrow(expect.objectContaining({ code: "agent_parameter_invalid" }));
      }
    });
  });

  describe("when an emoji straddles the text caps", () => {
    const atValueCap = "a".repeat(MAX_PARAMETER_VALUE_LENGTH - 1) + "🚀";

    it("does not leave half a surrogate pair in the default", () => {
      const { parameters } = normalizeParameterSchema({
        properties: { note: { type: "string", default: atValueCap } },
      });

      expect(isWellFormed(parameters[0]?.defaultValue)).toBe(true);
      expect(parameters[0]?.defaultValue).toBe("a".repeat(MAX_PARAMETER_VALUE_LENGTH - 1));
    });

    it("does not leave half a surrogate pair in an option", () => {
      const { parameters } = normalizeParameterSchema({
        properties: { note: { type: "string", enum: [atValueCap] } },
      });

      expect(isWellFormed(parameters[0]?.options?.[0])).toBe(true);
      expect(parameters[0]?.options).toEqual(["a".repeat(MAX_PARAMETER_VALUE_LENGTH - 1)]);
    });

    it("does not leave half a surrogate pair in the description", () => {
      const { parameters } = normalizeParameterSchema({
        properties: {
          note: {
            type: "string",
            description: "a".repeat(MAX_PARAMETER_DESCRIPTION_LENGTH - 1) + "🚀",
          },
        },
      });

      expect(isWellFormed(parameters[0]?.description)).toBe(true);
      expect(parameters[0]?.description).toBe("a".repeat(MAX_PARAMETER_DESCRIPTION_LENGTH - 1));
    });
  });

  describe("when a property is declared secret", () => {
    it("refuses it: secrets stay scenario-declared", () => {
      expect(() =>
        normalizeParameterSchema({
          properties: { token: { type: "string", secret: true } },
        }),
      ).toThrow(expect.objectContaining({ code: "agent_parameter_invalid" }));
      expect(
        normalizeParameterSchema({
          properties: { token: { type: "string" } },
        }).parameters[0],
      ).not.toHaveProperty("secret");
    });
  });
});
