/**
 * The size limits a caller's JSON schema must meet before anything compiles it: values, nesting
 * depth and serialised bytes, walked without recursion.
 * @see specs/ai-gateway/langwatch-models-chat-responses.feature
 */
import { describe, expect, it } from "vitest";

import {
  checkInstantEvalJsonSchemaSize,
  INSTANT_EVAL_JSON_SCHEMA_LIMITS,
} from "../instant-eval-json-schema-size.ts";

/** An object schema of `count` string properties: 3 + 2 * count values. */
function flatSchema(count: number): Record<string, unknown> {
  const properties = Object.fromEntries(
    Array.from({ length: count }, (_, index) => [`p${index}`, { type: "string" }]),
  );
  return { type: "object", properties };
}

/** `depth` JSON objects nested in each other: every object or array is one level. */
function nested(depth: number): unknown {
  let value: Record<string, unknown> = { type: "string" };
  for (let level = 1; level < depth; level++) value = { not: value };
  return value;
}

/** A schema of `levels` nested properties: two JSON levels each. */
function deepSchema(levels: number): unknown {
  let schema: Record<string, unknown> = { type: "string" };
  for (let level = 1; level < levels; level++) schema = { properties: { a: schema } };
  return schema;
}

describe("checkInstantEvalJsonSchemaSize", () => {
  /** 3 + 2 * 248 + the title and its text: exactly 500. */
  const atTheLimit = { ...flatSchema(248), title: "t" };

  it("takes a schema of exactly the value limit", () => {
    const schema = atTheLimit;

    expect(checkInstantEvalJsonSchemaSize(schema)).toEqual({ outcome: "within" });
  });

  it("refuses one value over the limit, naming the values limit", () => {
    const schema = { ...atTheLimit, description: "d" };

    expect(checkInstantEvalJsonSchemaSize(schema)).toMatchObject({
      outcome: "too_large",
      limit: "values",
    });
  });

  it("counts enum entries and array items as values", () => {
    const schema = {
      type: "object",
      properties: { e: { enum: Array.from({ length: 600 }, (_, index) => `v${index}`) } },
    };

    expect(checkInstantEvalJsonSchemaSize(schema)).toMatchObject({ limit: "values" });
  });

  it("takes JSON nested exactly the depth limit deep and refuses one level more", () => {
    const { depth } = INSTANT_EVAL_JSON_SCHEMA_LIMITS;

    expect(checkInstantEvalJsonSchemaSize(nested(depth))).toEqual({ outcome: "within" });
    expect(checkInstantEvalJsonSchemaSize(nested(depth + 1))).toMatchObject({
      limit: "depth",
    });
  });

  it("refuses a schema 10,000 levels deep by name, without overflowing the stack", () => {
    expect(() => checkInstantEvalJsonSchemaSize(deepSchema(10_000))).not.toThrow();
    expect(checkInstantEvalJsonSchemaSize(deepSchema(10_000))).toMatchObject({
      outcome: "too_large",
    });
  });

  it("refuses a few values holding more than the byte limit, counting UTF-8 bytes", () => {
    const description = "é".repeat(INSTANT_EVAL_JSON_SCHEMA_LIMITS.bytes / 2);
    const schema = { type: "object", description };

    expect(checkInstantEvalJsonSchemaSize(schema)).toMatchObject({ limit: "bytes" });
  });

  it("counts long property names towards the byte limit", () => {
    const name = "n".repeat(INSTANT_EVAL_JSON_SCHEMA_LIMITS.bytes);
    const schema = { type: "object", properties: { [name]: { type: "string" } } };

    expect(checkInstantEvalJsonSchemaSize(schema)).toMatchObject({ limit: "bytes" });
  });

  it("names the limit it broke in the message", () => {
    const refused = checkInstantEvalJsonSchemaSize(deepSchema(10_000));

    expect(refused.outcome === "too_large" && refused.message).toContain(
      String(INSTANT_EVAL_JSON_SCHEMA_LIMITS.depth),
    );
  });

  describe("given a schema with references", () => {
    const strings = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => [`p${index}`, { type: "string" }]),
      );

    it("takes a definition used a few times", () => {
      const schema = {
        type: "object",
        $defs: { verdict: { type: "string", enum: ["pass", "fail"] } },
        properties: {
          first: { $ref: "#/$defs/verdict" },
          second: { $ref: "#/$defs/verdict" },
        },
      };

      expect(checkInstantEvalJsonSchemaSize(schema)).toEqual({ outcome: "within" });
    });

    it("counts each $ref as a copy of its target", () => {
      const schema = {
        type: "object",
        $defs: { x: { type: "object", properties: strings(60) } },
        properties: Object.fromEntries(
          Array.from({ length: 10 }, (_, index) => [`s${index}`, { $ref: "#/$defs/x" }]),
        ),
      };

      expect(checkInstantEvalJsonSchemaSize(schema)).toMatchObject({ limit: "values" });
    });

    it("refuses a definition used twice at each of 30 levels, a 1 KB schema", () => {
      const defs: Record<string, unknown> = { n0: { type: "string" } };
      for (let level = 1; level <= 30; level++) {
        const below = { $ref: `#/$defs/n${level - 1}` };
        defs[`n${level}`] = { allOf: [below, below] };
      }
      const schema = { type: "object", $defs: defs, properties: { a: { $ref: "#/$defs/n30" } } };

      expect(checkInstantEvalJsonSchemaSize(schema)).toMatchObject({ limit: "values" });
    });

    it.each([
      ["refers to its root", { type: "object", properties: { child: { $ref: "#" } } }],
      [
        "refers to itself through a definition",
        {
          $defs: { node: { type: "object", properties: { next: { $ref: "#/$defs/node" } } } },
          $ref: "#/$defs/node",
        },
      ],
      ["points to another document", { $ref: "https://example.com/schema.json" }],
      ["points to an anchor", { $defs: { a: { $anchor: "a" } }, $ref: "#a" }],
      ["uses $dynamicRef", { $dynamicRef: "#node" }],
      ["sets $id below its root", { properties: { a: { $id: "https://example.com/a" } } }],
    ])("refuses a schema that %s, naming references", (_name, schema) => {
      expect(checkInstantEvalJsonSchemaSize(schema)).toMatchObject({
        outcome: "too_large",
        limit: "references",
      });
    });

    it("reads a $ref inside a literal as data, and a property named $ref as a name", () => {
      const schema = {
        type: "object",
        properties: {
          $ref: { type: "string" },
          tag: { const: { $ref: "#" } },
          sample: { type: "object", examples: [{ $ref: "https://example.com" }] },
        },
      };

      expect(checkInstantEvalJsonSchemaSize(schema)).toEqual({ outcome: "within" });
    });

    it("refuses a $ref to nothing, so no decoy can stand in for the real target", () => {
      const schema = { type: "object", properties: { a: { $ref: "#/$defs/missing" } } };

      expect(checkInstantEvalJsonSchemaSize(schema)).toMatchObject({ limit: "references" });
    });

    /** Ajv strips a trailing `#` or `#/` and decodes `%`: these point elsewhere than they read. */
    it.each([
      ["a second #", "#/$defs/n#"],
      ["a trailing #/", "#/$defs/n#/"],
      ["the bare #/", "#/"],
      ["a percent escape", "#/$defs/n%31"],
      ["an empty segment", "#/$defs//n"],
      ["a dot segment", "#/$defs/../$defs/n"],
      ["a line separator", "#/$defs/n\u2028"],
      ["a paragraph separator", "#/$defs/n\u2029"],
      ["a letter outside ASCII", "#/$defs/n\u00e9"],
      ["a space", "#/$defs/n x"],
      ["a tilde that is not ~0 or ~1", "#/$defs/n~2"],
    ])("refuses a $ref with %s", (_name, reference) => {
      const schema = {
        type: "object",
        $defs: {
          n: { type: "string" },
          "n#": { type: "string" },
          "": { type: "string" },
          "n\u2028": { type: "string" },
          "n\u2029": { type: "string" },
          "n\u00e9": { type: "string" },
          "n x": { type: "string" },
          "n~2": { type: "string" },
        },
        properties: { a: { $ref: reference } },
      };

      expect(checkInstantEvalJsonSchemaSize(schema)).toMatchObject({ limit: "references" });
    });

    it.each([
      ["a definition", "#/$defs/verdict_1.v-2"],
      ["an escaped name", "#/definitions/a~1b~0c"],
      ["a property path", "#/properties/answer/items"],
    ])("takes a plain pointer to %s", (_name, reference) => {
      const schema = {
        type: "object",
        $defs: { "verdict_1.v-2": { type: "string" } },
        definitions: { "a/b~c": { type: "string" } },
        properties: {
          answer: { type: "array", items: { type: "string" } },
          other: { $ref: reference },
        },
      };

      expect(checkInstantEvalJsonSchemaSize(schema)).toEqual({ outcome: "within" });
    });

    it("refuses the doubling schema written with trailing-# references", () => {
      const defs: Record<string, unknown> = { n0: { type: "string" } };
      for (let level = 1; level <= 26; level++) {
        const below = { $ref: `#/$defs/n${level - 1}#` };
        defs[`n${level}`] = { allOf: [below, below] };
      }
      const schema = { type: "object", $defs: defs, properties: { a: { $ref: "#/$defs/n26#" } } };

      expect(checkInstantEvalJsonSchemaSize(schema)).toMatchObject({ outcome: "too_large" });
    });
  });
});
