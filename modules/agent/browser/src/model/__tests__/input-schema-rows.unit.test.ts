/**
 * How the parameters table reads the JSON Schema shapes pydantic and zod register.
 *
 * @see specs/features/agents/connected-agents-ui.feature
 */

import { describe, expect, it } from "vitest";

import { inputSchemaRows } from "../input-schema-rows.ts";

describe("inputSchemaRows", () => {
  describe("given a pydantic schema with an optional value, an enum model and a list of models", () => {
    const rows = inputSchemaRows({
      type: "object",
      properties: {
        region: { anyOf: [{ type: "string" }, { type: "null" }], default: null },
        tier: { $ref: "#/$defs/Tier", default: "silver" },
        users: { type: "array", items: { $ref: "#/$defs/User" } },
        limit: { type: "integer", default: 3 },
        extra: { not: {} },
      },
      required: ["region", "users"],
      $defs: {
        Tier: { type: "string", enum: ["gold", "silver"] },
        User: {
          type: "object",
          properties: {
            role: { type: "string", default: "MEMBER" },
            team: { $ref: "#/$defs/Team" },
          },
          required: ["role"],
        },
        Team: { type: "object", properties: { name: { type: "string" } } },
      },
    });

    it("reads a value that may be null as optional, whatever required lists", () => {
      expect(rows[0]).toMatchObject({ name: "region", type: "string", required: false });
      expect(rows[0]?.defaultText).toBe("null");
    });

    it("follows a $defs reference to the enum it names, keeping the property's default", () => {
      expect(rows[1]).toMatchObject({
        name: "tier",
        type: "string",
        options: ["gold", "silver"],
        defaultText: "silver",
      });
    });

    it("reads a list of models as a list of object with its fields, two levels deep", () => {
      expect(rows[2]).toMatchObject({ name: "users", type: "list of object", required: true });
      expect(rows[2]?.fields).toEqual([
        {
          name: "role",
          type: "string",
          options: [],
          required: true,
          defaultText: "MEMBER",
          fields: [],
        },
        {
          name: "team",
          type: "object",
          options: [],
          required: false,
          defaultText: null,
          fields: [],
        },
      ]);
    });

    it("reads a shape it does not know as any value", () => {
      expect(rows[3]).toMatchObject({ name: "limit", type: "integer", defaultText: "3" });
      expect(rows[4]).toMatchObject({ name: "extra", type: "any value", defaultText: null });
    });
  });

  it("reads no rows when the agent view carries no input schema", () => {
    expect(inputSchemaRows(undefined)).toEqual([]);
  });
});
