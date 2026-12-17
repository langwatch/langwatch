/**
 * @see modules/agent/specs/agent-input-schema.feature
 */
import { AgentParameterInvalidError, INPUT_SCHEMA_MAX_DEPTH } from "@langwatch/agent-contract";
import { describe, expect, it } from "vitest";

import { assertStorableInputSchema } from "../connected-agent-input-schema.rules.ts";

describe("assertStorableInputSchema", () => {
  describe("given an input schema whose entity refers back to itself", () => {
    /** @scenario "Register refuses an input schema that refers to itself" */
    it.each([
      {
        how: "directly",
        schema: {
          type: "object",
          properties: { tree: { $ref: "#/$defs/Node" } },
          $defs: {
            Node: {
              type: "object",
              properties: { children: { type: "array", items: { $ref: "#/$defs/Node" } } },
            },
          },
        },
        closes: "#/$defs/Node",
      },
      {
        how: "through another entity",
        schema: {
          type: "object",
          properties: { user: { $ref: "#/$defs/User" } },
          $defs: {
            User: { type: "object", properties: { team: { $ref: "#/$defs/Team" } } },
            Team: { type: "object", properties: { lead: { $ref: "#/$defs/User" } } },
          },
        },
        closes: "#/$defs/",
      },
      {
        how: "through the root",
        schema: { type: "object", properties: { again: { $ref: "#" } } },
        closes: "#",
      },
      {
        how: "through a property named default",
        schema: { type: "object", properties: { default: { $ref: "#" } } },
        closes: "#",
      },
      {
        how: "through a $defs entry named enum",
        schema: {
          type: "object",
          properties: { status: { $ref: "#/$defs/enum" } },
          $defs: { enum: { type: "object", properties: { next: { $ref: "#/$defs/enum" } } } },
        },
        closes: "#/$defs/enum",
      },
    ])("refuses one that recurses $how, naming where the cycle closes", ({ schema, closes }) => {
      expect(() => assertStorableInputSchema(schema)).toThrow(AgentParameterInvalidError);
      expect(() => assertStorableInputSchema(schema)).toThrow(`refers to itself at ${closes}`);
    });
  });

  describe("given two properties sharing one definition and a default shaped like a link", () => {
    /** @scenario "Register accepts shared definitions and a default shaped like a link" */
    it("accepts it", () => {
      const schema = {
        type: "object",
        properties: {
          owner: { $ref: "#/$defs/User" },
          members: {
            type: "array",
            items: { $ref: "#/$defs/User" },
            default: [{ $ref: "users[0]" }, { $ref: "#" }],
          },
        },
        $defs: { User: { type: "object", properties: { role: { type: "string" } } } },
      };

      expect(() => assertStorableInputSchema(schema)).not.toThrow();
    });
  });

  describe("given a property named default whose own default holds objects shaped like links", () => {
    it("accepts it, since a default's contents are values, not schemas", () => {
      const schema = {
        type: "object",
        properties: {
          default: { type: "array", default: [{ $ref: "users[0]" }, { $ref: "#" }] },
        },
      };

      expect(() => assertStorableInputSchema(schema)).not.toThrow();
    });
  });

  describe("given a property that refers to an entity by its plain-name anchor", () => {
    it("accepts it, since an anchor is not a JSON Pointer to the root", () => {
      const schema = {
        type: "object",
        properties: { home: { $ref: "#addr" } },
        $defs: { Address: { $anchor: "addr", type: "string" } },
      };

      expect(() => assertStorableInputSchema(schema)).not.toThrow();
    });
  });

  describe("given an input schema nested past the depth cap", () => {
    /** @scenario "Register refuses an input schema nested more than 64 levels deep" */
    it.each([
      { how: "10,000 levels deep", depth: 10_000 },
      { how: "one level over the cap", depth: INPUT_SCHEMA_MAX_DEPTH + 1 },
    ])("refuses a schema $how instead of overflowing the stack", ({ depth }) => {
      const schema = nestedArrays(depth);

      expect(() => assertStorableInputSchema(schema)).toThrow(AgentParameterInvalidError);
      expect(() => assertStorableInputSchema(schema)).toThrow(
        `nests more than ${INPUT_SCHEMA_MAX_DEPTH} levels`,
      );
    });
  });

  describe("given a nested object model just under the depth cap", () => {
    it("accepts it", () => {
      const schema = nestedModel(Math.floor((INPUT_SCHEMA_MAX_DEPTH - 1) / 2));

      expect(() => assertStorableInputSchema(schema)).not.toThrow();
    });
  });

  describe("given no input schema", () => {
    it("accepts it", () => {
      expect(() => assertStorableInputSchema(undefined)).not.toThrow();
    });
  });
});

/** `{"a":[[[…]]]}` whose JSON nests `depth` levels, the root counted as one. */
function nestedArrays(depth: number): Record<string, unknown> {
  let inner: unknown[] = [];
  for (let level = 2; level < depth; level++) inner = [inner];
  return { a: inner };
}

/** An object model `levels` deep, as zod inlines it: each level is `properties` then a name. */
function nestedModel(levels: number): Record<string, unknown> {
  let inner: Record<string, unknown> = { type: "string" };
  for (let level = 0; level < levels; level++) {
    inner = { type: "object", properties: { child: inner }, required: ["child"] };
  }
  return inner;
}
