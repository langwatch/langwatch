/**
 * @see modules/agent/specs/agent-input-schema.feature
 */
import { describe, expect, it } from "vitest";

import { readAgentInputSchema } from "../agent-view.rules.ts";

const CALL_BLOCK = {
  language: "python",
  code: "def execute(input):\n    return {'reply': 'hi'}\n",
} as const;

const WORLD = { name: "world", defaultValue: "busy", options: ["busy", "quiet"] };
const USERS_SCHEMA = {
  type: "object",
  properties: { role: { type: "string", default: "MEMBER" } },
};
const ACCOUNT_SCHEMA = { type: "object", properties: { plan: { type: "string" } } };

describe("readAgentInputSchema", () => {
  describe("given a connected agent registered with a required region and a tier with options", () => {
    /** @scenario "A connected agent's registered parameters read as one input schema" */
    it("reads both as properties of one object schema", () => {
      const schema = readAgentInputSchema({
        type: "connected",
        config: {
          parameters: [
            { name: "region", type: "string", required: true },
            { name: "tier", type: "string", options: ["gold", "silver"] },
          ],
        },
      });

      expect(schema).toEqual({
        type: "object",
        properties: {
          region: { type: "string" },
          tier: { type: "string", enum: ["gold", "silver"] },
        },
        required: ["region"],
      });
    });
  });

  describe("given a connector with a list fixture type, a single one and a run parameter", () => {
    /** @scenario "A Scenario Connector's fixture types and run parameters read as one input schema" */
    it("refers to each entity in $defs, fixture types first", () => {
      const schema = readAgentInputSchema({
        type: "connector",
        config: {
          call: CALL_BLOCK,
          runParameters: [WORLD],
          fixtureTypes: [
            { name: "users", list: true, schema: USERS_SCHEMA },
            { name: "account", list: false, description: "The merchant", schema: ACCOUNT_SCHEMA },
          ],
        },
      });

      expect(Object.keys(schema.properties)).toEqual(["users", "account", "world"]);
      expect(schema.properties.users).toEqual({
        type: "array",
        items: { $ref: "#/$defs/users" },
      });
      expect(schema.properties.account).toEqual({
        $ref: "#/$defs/account",
        description: "The merchant",
      });
      expect(schema.properties.world).toEqual({ default: "busy", enum: ["busy", "quiet"] });
      expect(schema.$defs).toEqual({ users: USERS_SCHEMA, account: ACCOUNT_SCHEMA });
    });
  });

  describe("given an HTTP agent whose config declares world", () => {
    /** @scenario "An authored agent's run parameters read as one input schema" */
    it("reads world as its only property", () => {
      const schema = readAgentInputSchema({
        type: "http",
        config: { url: "https://agent.test/chat", runParameters: [WORLD] },
      });

      expect(schema).toEqual({
        type: "object",
        properties: { world: { default: "busy", enum: ["busy", "quiet"] } },
      });
    });
  });

  describe("given a voice agent", () => {
    /** @scenario "A voice agent declares no inputs" */
    it("reads an object schema with no properties", () => {
      const schema = readAgentInputSchema({
        type: "voice",
        config: { transport: "elevenlabs_convai", agentId: "el_1", runParameters: [WORLD] },
      });

      expect(schema).toEqual({ type: "object", properties: {} });
    });
  });
});
