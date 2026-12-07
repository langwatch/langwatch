/**
 * The fixture entity types a Scenario Connector declares, as its config schema reads them.
 * @vitest-environment node
 * @see modules/agent/specs/scenario-connector-agent.feature
 */
import { describe, expect, it } from "vitest";

import {
  CONNECTOR_FIXTURE_TYPES_MAX_BYTES,
  type ConnectorFixtureType,
  FIXTURE_FILL_MAX_BYTES,
  MAX_CONNECTOR_FIXTURE_TYPES,
  MAX_FIXTURE_SCHEMA_DEPTH,
  connectorAgentConfigSchema,
  fillFixture,
  parseAgentConfig,
} from "../index.ts";

const call = { language: "python", code: "def execute(input):\n    return {'reply': 'hi'}\n" };

const users = {
  name: "users",
  list: true,
  description: "The shop's users",
  schema: {
    type: "object",
    properties: {
      email: { type: "string" },
      role: { type: "string", enum: ["ADMIN", "MEMBER"], default: "MEMBER" },
    },
    required: ["email"],
  },
};
const project = {
  name: "project",
  list: false,
  schema: { type: "object", properties: { plan: { type: "string", default: "free" } } },
};

const accepts = (fixtureTypes: unknown, extra: Record<string, unknown> = {}) =>
  connectorAgentConfigSchema.validate({ call, fixtureTypes, ...extra });

/** An object schema whose nodes nest `levels` deep, the root counted as one. */
function nested(levels: number): Record<string, unknown> {
  if (levels === 1) return { type: "string" };
  return { type: "object", properties: { child: nested(levels - 1) } };
}

/** A JSON object `levels` deep: `{"a": {"a": ... {}}}`, the outer object counted as one. */
function deepObject(levels: number): Record<string, unknown> {
  let value: Record<string, unknown> = {};
  for (let level = 1; level < levels; level++) value = { a: value };
  return value;
}

describe("a connector's fixture types", () => {
  describe("given a list type and a single type", () => {
    /** @scenario "A connector declares fixture entity types, each with a JSON Schema" */
    it("keeps both with their names, list flags, descriptions and schemas", () => {
      const config = { call, secretNames: [], fixtureTypes: [users, project] };

      expect(parseAgentConfig("connector", config)).toEqual(config);
    });
  });

  describe("given a schema outside the supported keywords", () => {
    /** @scenario "A fixture schema uses only the supported JSON Schema keywords" */
    it.each([
      ["an unsupported keyword", { type: "object", pattern: "^a" }],
      [
        "properties on a string",
        { type: "object", properties: { a: { type: "string", properties: {} } } },
      ],
      ["items on an object", { type: "object", items: { type: "string" } }],
      ["a required name it does not list", { type: "object", properties: {}, required: ["email"] }],
      ["an unsupported type", { type: "object", properties: { a: { type: "date" } } }],
      ["a root that is not an object", { type: "array", items: { type: "object" } }],
      ["a description over 500 characters", { type: "object", description: "x".repeat(501) }],
      [
        "more than 50 enum values",
        {
          type: "object",
          properties: { a: { enum: Array.from({ length: 51 }, (_, index) => index) } },
        },
      ],
      [
        "a reserved property name",
        { type: "object", properties: { constructor: { type: "string" } } },
      ],
      ["more than 8 levels", nested(MAX_FIXTURE_SCHEMA_DEPTH + 1)],
      [
        "a default nesting more than 8 levels",
        { type: "object", default: deepObject(MAX_FIXTURE_SCHEMA_DEPTH + 1) },
      ],
    ])("refuses %s", (_case, schema) => {
      expect(accepts([{ name: "users", list: true, schema }])).toBe(false);
    });

    it("accepts a schema exactly 8 levels deep", () => {
      expect(
        accepts([{ name: "users", list: true, schema: nested(MAX_FIXTURE_SCHEMA_DEPTH) }]),
      ).toBe(true);
    });
  });

  describe("given a default that breaks its own schema", () => {
    /** @scenario "A fixture schema's default fits its own schema" */
    it.each([
      ["a number where the schema says string", { type: "string", default: 3 }],
      ["a value outside the enum", { type: "string", enum: ["ADMIN"], default: "OWNER" }],
      [
        "an object missing a required field with no default",
        { type: "object", properties: { id: { type: "string" } }, required: ["id"], default: {} },
      ],
    ])("refuses %s", (_case, role) => {
      const schema = { type: "object", properties: { role } };

      expect(accepts([{ name: "users", list: true, schema }])).toBe(false);
    });

    it("accepts a default that fits, a required field with a default included", () => {
      const role = {
        type: "object",
        properties: { id: { type: "string", default: "role_1" } },
        required: ["id"],
        default: {},
      };

      expect(
        accepts([{ name: "users", list: true, schema: { type: "object", properties: { role } } }]),
      ).toBe(true);
    });
  });

  describe("given a name declared as both a run parameter and a fixture type", () => {
    /** @scenario "A fixture type cannot share a name with a run parameter" */
    it("refuses it, and accepts the same types with no clash", () => {
      expect(accepts([users], { runParameters: [{ name: "users" }] })).toBe(false);
      expect(accepts([users], { runParameters: [{ name: "persona" }] })).toBe(true);
    });
  });

  describe("given too many types, too large types or a repeated name", () => {
    const typeNamed = (name: string) => ({ ...project, name });

    /** @scenario "A connector declares at most 20 fixture types and 64 KiB of them" */
    it("refuses 21 types and accepts 20", () => {
      const types = (count: number) =>
        Array.from({ length: count }, (_, index) => typeNamed(`entity_${index}`));

      expect(MAX_CONNECTOR_FIXTURE_TYPES).toBe(20);
      expect(accepts(types(21))).toBe(false);
      expect(accepts(types(20))).toBe(true);
    });

    /** @scenario "A connector declares at most 20 fixture types and 64 KiB of them" */
    it("refuses types over 64 KiB together", () => {
      const notes = "x".repeat(CONNECTOR_FIXTURE_TYPES_MAX_BYTES / 2);
      const large = (name: string) => ({
        name,
        list: false,
        schema: { type: "object", properties: { notes: { type: "string", default: notes } } },
      });

      expect(accepts([large("first")])).toBe(true);
      expect(accepts([large("first"), large("second")])).toBe(false);
    });

    /** @scenario "A connector declares at most 20 fixture types and 64 KiB of them" */
    it("refuses two types of one name", () => {
      expect(accepts([project, typeNamed("project")])).toBe(false);
    });
  });

  describe("given list defaults that multiply as they fill", () => {
    // About 2.4 KB declared: 200 teams, each filled with 200 members, each with a 1 KB note,
    // would fill to about 40 MB.
    const emptyObjects = Array.from({ length: 200 }, () => ({}));
    const members = {
      type: "array",
      default: emptyObjects,
      items: {
        type: "object",
        properties: { note: { type: "string", default: "x".repeat(1024) } },
      },
    } as const;
    const teams = {
      type: "array",
      default: emptyObjects,
      items: { type: "object", properties: { members } },
    } as const;
    const multiplying: ConnectorFixtureType = {
      name: "orgs",
      list: true,
      schema: { type: "object", properties: { teams } },
    };

    /** @scenario "Filling a fixture copies at most 64 KiB of defaults" */
    it("refuses the config at the multiplying default", () => {
      expect(FIXTURE_FILL_MAX_BYTES).toBe(64 * 1024);
      expect(accepts([multiplying])).toBe(false);
    });

    /** @scenario "Filling a fixture copies at most 64 KiB of defaults" */
    it("refuses the fill once the copied defaults pass 64 KiB", () => {
      const filled = fillFixture({ value: [{}], type: multiplying });

      expect(filled).toMatchObject({
        ok: false,
        path: expect.stringMatching(/^orgs\[0\]\.teams\[0\]\.members\[\d+\]\.note$/),
        reason: "brings the filled defaults past 64 KiB",
        tooLarge: true,
        bytes: expect.any(Number),
      });
    });
  });

  describe("given a config stored with a fixtures dataset", () => {
    /** @scenario "A stored connector config with a fixtures dataset still parses and keeps it" */
    it("keeps the fixturesDatasetId", () => {
      const stored = { call, secretNames: [], fixturesDatasetId: "dataset_1" };

      expect(parseAgentConfig("connector", stored)).toEqual(stored);
    });
  });
});
