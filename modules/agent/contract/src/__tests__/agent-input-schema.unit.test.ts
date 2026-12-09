/**
 * @see modules/agent/specs/agent-input-schema.feature
 */
import { describe, expect, it } from "vitest";

import type { ConnectedParameterDefinition } from "../config/connected.ts";
import type { ConnectorFixtureType } from "../config/connector.ts";
import {
  agentInputSchemaOf,
  inputSchemaFixtureTypes,
  inputSchemaParameters,
} from "../config/input-schema.ts";

const parameters: ConnectedParameterDefinition[] = [
  { name: "region", type: "string", description: "Where the shop runs", required: true },
  { name: "tier", type: "string", defaultValue: "gold", options: ["gold", "silver"] },
  { name: "budget", type: "number", defaultValue: 10, required: true },
  { name: "world" },
];

const fixtureTypes: ConnectorFixtureType[] = [
  {
    name: "users",
    list: true,
    description: "The shop's customers",
    schema: {
      type: "object",
      description: "One customer",
      properties: { role: { type: "string", default: "MEMBER" } },
      required: ["role"],
    },
  },
  {
    name: "account",
    list: false,
    description: "The merchant account",
    schema: { type: "object", description: "An account", properties: {} },
  },
];

describe("agentInputSchemaOf", () => {
  describe("given run parameters and fixture types as an agent declares them today", () => {
    describe("when they are mapped into an input schema and read back", () => {
      /** @scenario "Declarations read back unchanged through the input schema" */
      it("reads back the same parameters and fixture types", () => {
        const schema = agentInputSchemaOf({ parameters, fixtureTypes });

        expect(inputSchemaParameters(schema)).toEqual(parameters);
        expect(inputSchemaFixtureTypes(schema)).toEqual(fixtureTypes);
      });
    });
  });

  describe("given a parameter named like a property of every object", () => {
    it("keeps it as its own input", () => {
      const schema = agentInputSchemaOf({ parameters: [{ name: "constructor" }] });

      expect(inputSchemaParameters(schema)).toEqual([{ name: "constructor" }]);
    });
  });

  describe("given an entity property whose $ref points at no entity", () => {
    it("reads no fixture type and no parameter for it", () => {
      const schema = {
        type: "object" as const,
        properties: { users: { $ref: "#/$defs/missing" } },
      };

      expect(inputSchemaFixtureTypes(schema)).toEqual([]);
      expect(inputSchemaParameters(schema)).toEqual([]);
    });
  });
});
