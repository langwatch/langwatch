/**
 * Every schema the rule refuses for its shape: each branch, required and optional.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */
import { describe, expect, it } from "vitest";

import { INSTANT_EVAL_JSON_SCHEMA_REFUSALS } from "../instant-eval-json-schema-fit.ts";
import { schemaRule } from "./support/json-schema-fit.test-fakes.ts";

const { polite, object, of, reasonOf } = schemaRule;

/** The reason for a field beside a good verdict, when the field is required and when it is not. */
const beside = (extra: unknown) => ({
  required: reasonOf(object({ ok: polite, extra }, ["ok", "extra"])),
  optional: reasonOf(object({ ok: polite, extra }, ["ok"])),
});

const good = object({ ok: polite }, ["ok"]);

describe("given a field understood in full that a decision cannot write", () => {
  /** @scenario "A field only a writer could fill is sent to an LLM" */
  it.each([
    ["free text", { type: "string" }, "free_text"],
    ["an untyped field", {}, "free_text"],
    ["a schema of true", true, "free_text"],
    ["a schema of false", false, "unsupported_keyword"],
    ["a bare object", { type: "object" }, "nested_value"],
    ["a list", { type: "array", items: { type: "string" } }, "nested_value"],
    ["a union with null", { anyOf: [{ type: "string" }, { type: "null" }] }, "union"],
    ["a type list", { type: ["string", "number"] }, "union"],
    ["an integer", { type: "integer" }, "number_meaning_unknown"],
    ["a number", { type: "number" }, "number_meaning_unknown"],
    ["null", { type: "null" }, "nullable"],
    ["text or null", { type: ["string", "null"] }, "nullable"],
  ])("refuses %s when it is required", (_name, field, reason) => {
    expect(beside(field)).toEqual({ required: reason, optional: "fits" });
  });
});

describe("given a field the rule does not understand in full", () => {
  /** @scenario "A schema is filled only when every property is understood" */
  it.each([
    ["a pattern", { type: "string", pattern: "^a" }, "free_text"],
    ["a broken pattern", { type: "string", pattern: "(" }, "free_text"],
    ["a format", { type: "string", format: "date-time" }, "free_text"],
    ["untyped items", { items: {} }, "nested_value"],
    ["untyped properties", { properties: {} }, "nested_value"],
    ["untyped extra properties", { additionalProperties: false }, "nested_value"],
    ["an untyped rule", { minLength: 1 }, "unsupported_keyword"],
    ["an object", { type: "object", properties: {} }, "nested_value"],
    ["a list of objects", { type: "array", items: { type: "object" } }, "nested_value"],
    ["a described item", { type: "array", items: { type: "string", title: "x" } }, "nested_value"],
    ["a list with a length", { type: "array", minItems: 1 }, "nested_value"],
    ["a reference", { $ref: "#/$defs/x" }, "reference"],
    ["a dynamic reference", { $dynamicRef: "#x" }, "reference"],
    ["a wider union", { anyOf: [{ type: "string" }, { type: "number" }] }, "union"],
    ["a worded union", { anyOf: [{ type: "string", title: "x" }, { type: "null" }] }, "union"],
    [
      "a union with a rule",
      { anyOf: [{ type: "string" }, { type: "null" }], minLength: 1 },
      "union",
    ],
    ["a not", { not: { type: "string" } }, "union"],
    ["a nullable list type", { type: ["array", "null"], items: {} }, "nullable"],
    ["a nullable boolean keyword", { type: "boolean", nullable: true }, "nullable"],
    ["a null constant", { const: null }, "nullable"],
    ["choices with null", { enum: ["a", "b", null] }, "nullable"],
    ["an object constant", { const: { a: 1 } }, "nested_value"],
    ["a list constant", { const: [1] }, "nested_value"],
    ["choices holding an object", { enum: ["a", { b: 1 }] }, "nested_value"],
    ["a typed list of numbers", { type: "integer", enum: [1, 2] }, "unusable_choices"],
    ["mixed choices", { enum: ["a", 1] }, "unusable_choices"],
    ["words typed as numbers", { type: "integer", enum: ["a", "b"] }, "unusable_choices"],
    ["choices apart by case only", { enum: ["Toxic", "toxic"] }, "unusable_choices"],
    ["a blank choice", { enum: ["a", " "] }, "unusable_choices"],
    ["a const with an enum", { const: "a", enum: ["a", "b"] }, "unsupported_keyword"],
    ["choices with a length", { enum: ["x", "y"], minLength: 1 }, "unsupported_keyword"],
    ["a constant with a length", { const: "x", minLength: 1 }, "unsupported_keyword"],
    ["one choice with a length", { enum: ["x"], minLength: 1 }, "unsupported_keyword"],
    ["a boolean with a custom word", { type: "boolean", "x-ui": 1 }, "unsupported_keyword"],
    ["examples", { type: "boolean", examples: [true] }, "unsupported_keyword"],
    ["a comment", { type: "boolean", $comment: "true when rude" }, "unsupported_keyword"],
    ["a misread flag", { type: "boolean", readOnly: "x" }, "unsupported_keyword"],
    ["a __proto__ choice", { enum: ["__proto__", "b"] }, "unsafe_name"],
  ])("refuses %s, required or not", (_name, field, reason) => {
    expect(beside(field)).toEqual({ required: reason, optional: reason });
  });

  it("refuses more choices than a backend takes, and takes as many as it does", () => {
    const words = Array.from({ length: 256 }, (_, at) =>
      [at >> 4, at & 15].map((n) => `word${String.fromCharCode(97 + n)}`).join(" "),
    );
    expect(reasonOf(object({ label: { enum: words } }, ["label"]))).toBe("unusable_choices");
    expect(reasonOf(object({ label: { enum: words.slice(0, 255) } }, ["label"]))).toBe("fits");
  });

  it.each([
    ["a const", '{"const":1234567890123456789}'],
    ["a one-value enum", '{"enum":[1234567890123456789]}'],
    ["a typed const", '{"type":"integer","const":-9007199254740993}'],
  ])("refuses %s holding an integer JSON.parse has rounded", (_name, text) => {
    expect(beside(JSON.parse(text)).required).toBe("unsupported_keyword");
  });
});

describe("given a field that is not a valid schema", () => {
  /** @scenario "A schema that is not valid is refused wherever the fault is" */
  it.each([
    ["null", null],
    ["a number", 5],
    ["an unknown type", { type: "bool" }],
    ["no types", { type: [] }],
    ["a repeated type", { type: ["string", "string"] }],
    ["a title that is not text", { type: "string", title: 5 }],
    ["a description that is not text", { type: "string", description: 5 }],
    ["a bound that is not a number", { type: "number", minimum: "bad" }],
    ["an upper bound that is not a number", { type: "integer", maximum: null }],
    ["an infinite bound", { type: "number", maximum: Number.POSITIVE_INFINITY }],
    ["an empty enum", { enum: [] }],
    ["an enum that is not a list", { enum: "a" }],
    ["a repeated choice", { enum: ["x", "x"] }],
    ["one choice against its type", { type: "integer", enum: [1.5] }],
    ["a constant against its type", { type: "string", const: 1 }],
    ["an infinite constant", { const: Number.POSITIVE_INFINITY }],
    ["an infinite typed constant", { type: "number", const: Number.POSITIVE_INFINITY }],
    ["an infinite choice", { enum: [Number.POSITIVE_INFINITY] }],
  ])("refuses %s, required or not", (_name, field) => {
    expect(beside(field)).toEqual({ required: "invalid_schema", optional: "invalid_schema" });
  });
});

describe("given a nullable verdict", () => {
  /** @scenario "A nullable field is not filled with null" */
  it.each([
    ["a type list", { ...polite, type: ["boolean", "null"] }],
    ["choices with null", { enum: ["polite", "rude", null] }],
    ["the nullable keyword", { ...polite, nullable: true }],
  ])("refuses %s", (_name, label) => {
    expect(reasonOf(object({ label }, ["label"]))).toBe("nullable");
  });
});

describe("given a default on a field that would be left out", () => {
  /** @scenario "Leaving a field out never states its default" */
  it.each([
    ["choices", { enum: ["low", "high"], default: "low" }],
    ["a boolean", { type: "boolean", default: false }],
    ["text", { type: "string", default: "" }],
    ["a constant with another default", { const: "x", default: "y" }],
  ])("refuses %s", (_name, extra) => {
    expect(beside(extra).optional).toBe("omitted_default");
  });

  it("takes a null default, and any default on a field it writes", () => {
    expect(beside({ type: ["string", "null"], default: null }).optional).toBe("fits");
    expect(reasonOf(object({ ok: { ...polite, default: false } }, ["ok"]))).toBe("fits");
    expect(reasonOf(object({ ok: { ...polite, default: false } }))).toBe("fits");
    expect(beside({ const: "x", default: "y" }).required).toBe("fits");
  });
});

describe("given the root of a schema", () => {
  it.each([
    ["no schema", null, "root_not_object"],
    ["an array", [], "root_not_object"],
    ["a string root", { type: "string" }, "root_not_object"],
    ["a nullable root", { ...good, type: ["object", "null"] }, "root_not_object"],
    ["an untyped root", { properties: { ok: polite } }, "root_not_object"],
    ["a root keyword", { ...good, patternProperties: {} }, "unsupported_keyword"],
    ["an $id", { ...good, $id: "http://json-schema.org/draft-07/schema" }, "unsupported_keyword"],
    ["root examples", { ...good, examples: [{ ok: true }] }, "unsupported_keyword"],
    ["bad root examples", { ...good, examples: 5 }, "unsupported_keyword"],
    ["a root comment", { ...good, $comment: "ok means rude" }, "unsupported_keyword"],
    [
      "extra properties as a schema",
      { ...good, additionalProperties: { type: "string" } },
      "unsupported_keyword",
    ],
    ["an empty object", { type: "object" }, "no_verdict"],
    ["bad properties", { type: "object", properties: [] }, "invalid_schema"],
    ["null properties", { type: "object", properties: null }, "invalid_schema"],
    ["bad required", { ...good, required: "ok" }, "invalid_schema"],
    ["a required name that is not text", { ...good, required: [1] }, "invalid_schema"],
    ["duplicate required", { ...good, required: ["ok", "ok"] }, "invalid_schema"],
    ["required naming nothing", { ...good, required: ["b"] }, "required_field_undeclared"],
    ["a title that is a number", { ...good, title: 5 }, "invalid_schema"],
    ["a description that is a number", { ...good, description: 5 }, "invalid_schema"],
    ["a $defs that is a number", { ...good, $defs: 5 }, "invalid_schema"],
    ["a definitions that is a list", { ...good, definitions: [] }, "invalid_schema"],
    ["a $defs holding a number", { ...good, $defs: { x: 5 } }, "reference"],
    ["definitions nothing reads", { ...good, definitions: { x: {} } }, "reference"],
    ["an empty $defs", { ...good, $defs: {} }, "fits"],
    ["a $schema that is a number", { ...good, $schema: 7 }, "invalid_schema"],
    ["a $schema that is null", { ...good, $schema: null }, "invalid_schema"],
  ])("reads %s", (_name, schema, reason) => {
    expect(reasonOf(schema)).toBe(reason);
  });

  /** @scenario "A schema naming a draft the check cannot read is refused" */
  it.each([
    "http://json-schema.org/draft-04/schema#",
    "http://json-schema.org/draft-06/schema#",
    "https://json-schema.org/draft-07/schema#",
    "https://json-schema.org/draft-07/schema",
    "http://json-schema.org/draft/2020-12/schema",
    "http://json-schema.org/draft/2019-09/schema",
    "https://example.invalid/my-own-draft",
    "",
  ])("refuses the draft %j", ($schema) => {
    expect(reasonOf({ ...good, $schema })).toBe("unsupported_keyword");
  });

  it.each([
    "http://json-schema.org/draft-07/schema#",
    "http://json-schema.org/draft-07/schema",
    "https://json-schema.org/draft/2019-09/schema",
    "https://json-schema.org/draft/2019-09/schema#",
    "https://json-schema.org/draft/2020-12/schema",
    "https://json-schema.org/draft/2020-12/schema#",
  ])("takes the draft %j", ($schema) => {
    expect(reasonOf({ ...good, $schema })).toBe("fits");
  });
});

describe("given a hostile schema", () => {
  /** @scenario "Odd property names are kept and cannot reach a prototype" */
  it("refuses a property named __proto__", () => {
    const text = '{"type":"object","properties":{"__proto__":{"type":"boolean"}}}';
    expect(reasonOf(JSON.parse(text))).toBe("unsafe_name");
  });

  /** @scenario "A hostile schema is refused and never throws" */
  it("answers every kind of input without throwing", () => {
    const deep: Record<string, unknown> = { type: "boolean" };
    let nested: Record<string, unknown> = deep;
    for (let depth = 0; depth < 50_000; depth += 1) {
      const next: Record<string, unknown> = { type: "boolean" };
      nested.properties = { a: next };
      nested = next;
    }
    const cycle: Record<string, unknown> = { type: "boolean" };
    cycle.items = cycle;
    const wide = Object.fromEntries(
      Array.from({ length: 20_000 }, (_, index) => [`p${index}`, { type: "string" }]),
    );
    const long = {
      type: "boolean",
      description: `${"true ".repeat(50_000)}${", ".repeat(50_000)}`,
    };
    const inputs: unknown[] = [
      undefined,
      null,
      0,
      "x",
      true,
      [],
      [[]],
      {},
      { type: "object", properties: deep },
      object({ a: deep }),
      object({ a: cycle }),
      object({ a: long }, ["a"]),
      object(wide),
      object(wide, Object.keys(wide)),
      { type: "object", properties: Object.create(null) },
    ];
    const reasons = inputs.map((input) => {
      const result = of(input);
      return result.outcome === "refused" ? result.reason : "fits";
    });
    const refusals: readonly string[] = INSTANT_EVAL_JSON_SCHEMA_REFUSALS;
    expect(reasons.filter((reason) => !refusals.includes(reason))).toEqual([]);
  });
});
