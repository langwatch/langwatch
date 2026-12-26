/**
 * The caller's schema on the shared api: the slowest shapes the gateway's size limits allow compile
 * in a fixed budget, once per completion, and a schema far too deep is unusable, never a crash.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-completion.feature
 */
import { checkInstantEvalJsonSchemaSize } from "@langwatch/instant-eval-judge-contract/json-schema-size";
import AjvCore from "ajv/dist/core.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InstantEvalJsonSchemaAnswerService } from "../instant-eval-json-schema-answer.service.ts";

/** Characters of generated code; the slowest shape makes 134,830 of them. */
const CODE_BUDGET = 200_000;

/** Adds up the code Ajv generates: it turns each schema into one through `new Function`. */
function countGeneratedCode(): () => number {
  let characters = 0;
  const counted = new Proxy(Function, {
    construct(target, parts: string[]) {
      characters += parts.at(-1)?.length ?? 0;
      return Reflect.construct(target, parts) as object;
    },
  });
  vi.stubGlobal("Function", counted);
  return () => characters;
}

const range = (count: number) => Array.from({ length: count }, (_, index) => index);
const strings = (count: number) =>
  Object.fromEntries(range(count).map((index) => [`p${index}`, { type: "string" }]));

/** A chain of `depth` nested objects, the root counted as one level. */
function chain(depth: number): Record<string, unknown> {
  let schema: Record<string, unknown> = { type: "string" };
  for (let level = 1; level < depth; level++) {
    schema = { type: "object", properties: { a: schema } };
  }
  return schema;
}

/** One definition used from many places, as far as the limits allow: 10 uses of 20 fields. */
function fanOut(declared?: string): Record<string, unknown> {
  return {
    ...(declared ? { $schema: declared } : {}),
    type: "object",
    $defs: { x: { type: "object", properties: strings(20) } },
    properties: Object.fromEntries(range(10).map((index) => [`s${index}`, { $ref: "#/$defs/x" }])),
  };
}

/** The slowest shapes measured, each inside the size limits. */
const SLOWEST: readonly (readonly [string, Record<string, unknown>])[] = [
  ["flat string properties", { type: "object", properties: strings(248) }],
  [
    "required properties, no others allowed",
    { type: "object", properties: strings(160), required: range(160).map((i) => `p${i}`) },
  ],
  [
    "oneOf on every property",
    {
      type: "object",
      properties: Object.fromEntries(
        range(30).map((index) => [
          `o${index}`,
          { oneOf: [{ type: "string" }, { type: "number" }, { type: "array", items: {} }] },
        ]),
      ),
    },
  ],
  ["one definition used from 10 places", fanOut()],
  ["the same on draft 2020-12", fanOut("https://json-schema.org/draft/2020-12/schema")],
  ["the same on draft 2019-09", fanOut("https://json-schema.org/draft/2019-09/schema")],
  [
    "nested chains at the depth limit",
    { type: "object", properties: Object.fromEntries(range(2).map((i) => [`c${i}`, chain(63)])) },
  ],
  [
    "an enum of 490 values",
    { type: "object", properties: { e: { enum: range(490).map((i) => `v${i}`) } } },
  ],
];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the caller's schema on the shared api", () => {
  /** @scenario "The slowest schema the gateway's size limits allow is checked quickly" */
  it.each(SLOWEST)("checks %s within the code budget", (_name, schema) => {
    expect(checkInstantEvalJsonSchemaSize(schema)).toEqual({ outcome: "within" });
    const answers = InstantEvalJsonSchemaAnswerService.create();

    const generatedCode = countGeneratedCode();

    expect(answers.isSendable(schema)).toBe(true);
    answers.checkAnswerInput({ schema, input: {} });

    expect(generatedCode()).toBeGreaterThan(0);
    expect(generatedCode()).toBeLessThan(CODE_BUDGET);
  });

  /** @scenario "The slowest schema the gateway's size limits allow is checked quickly" */
  it("compiles a schema once for the sendable check and the answer check", () => {
    const compile = vi.spyOn(AjvCore.prototype, "compile");
    const answers = InstantEvalJsonSchemaAnswerService.create();
    const schema = { type: "object", properties: strings(3) };

    answers.isSendable(schema);
    answers.checkAnswerInput({ schema, input: { p0: "a" } });

    expect(compile).toHaveBeenCalledTimes(1);
  });

  /** @scenario "The slowest schema the gateway's size limits allow is checked quickly" */
  it("finds a 1 KB schema whose answer check doubles at each level unsendable without compiling it", () => {
    const compile = vi.spyOn(AjvCore.prototype, "compile");
    const defs: Record<string, unknown> = { n0: { type: "string" } };
    for (let level = 1; level <= 30; level++) {
      const below = { $ref: `#/$defs/n${level - 1}` };
      defs[`n${level}`] = { allOf: [below, below] };
    }
    const schema = { type: "object", $defs: defs, properties: { a: { $ref: "#/$defs/n30" } } };
    const answers = InstantEvalJsonSchemaAnswerService.create();

    expect(answers.isSendable(schema)).toBe(false);
    expect(compile).not.toHaveBeenCalled();
  });

  /** @scenario "The slowest schema the gateway's size limits allow is checked quickly" */
  it("checks uniqueItems over 8,000 non-scalar items in one pass, not pair by pair", () => {
    const answers = InstantEvalJsonSchemaAnswerService.create();
    const schema = { type: "object", properties: { a: { type: "array", uniqueItems: true } } };
    let reads = 0;
    const a = new Proxy(
      range(8_000).map((index) => [index]),
      {
        get(items, key, receiver) {
          if (typeof key === "string" && /^\d+$/.test(key)) reads++;
          return Reflect.get(items, key, receiver) as unknown;
        },
      },
    );

    expect(answers.isValidAgainst({ schema, json: { a } })).toBe(true);
    expect(reads).toBe(8_000);
  });

  /** @scenario "The slowest schema the gateway's size limits allow is checked quickly" */
  it.each([
    [
      "equal objects whose keys are in another order",
      [
        { a: 1, b: [2] },
        { b: [2], a: 1 },
      ],
    ],
    ["equal numbers written differently", [1, 1.0]],
    ["equal nested arrays", [[[1]], [[1]]]],
  ])("still refuses an answer whose items repeat: %s", (_name, items) => {
    const answers = InstantEvalJsonSchemaAnswerService.create();
    const schema = { type: "object", properties: { a: { type: "array", uniqueItems: true } } };

    expect(answers.checkAnswerInput({ schema, input: { a: items } })).toEqual({
      outcome: "failed",
      failure: "does_not_match_schema",
    });
  });

  it.each([
    ["one deep item", (deep: unknown) => [deep], { outcome: "valid" }],
    [
      "two equal deep items",
      (deep: unknown) => [deep, structuredClone(deep)],
      { outcome: "failed", failure: "does_not_match_schema" },
    ],
  ] as const)("checks uniqueItems over %s without running out of stack", (_n, items, outcome) => {
    const answers = InstantEvalJsonSchemaAnswerService.create();
    const schema = { type: "object", properties: { a: { type: "array", uniqueItems: true } } };
    let deep: unknown = [{ b: 1, a: 2 }];
    for (let level = 1; level < 2_500; level++) deep = [deep];

    expect(answers.checkAnswerInput({ schema, input: { a: items(deep) } })).toMatchObject(outcome);
  });

  it("takes items that differ only in type as distinct", () => {
    const answers = InstantEvalJsonSchemaAnswerService.create();
    const schema = { type: "object", properties: { a: { type: "array", uniqueItems: true } } };

    expect(
      answers.checkAnswerInput({ schema, input: { a: [1, "1", [1], { 1: 1 }] } }).outcome,
    ).toBe("valid");
  });

  /** @scenario "A schema nested deeper than the size limits allow is refused, not a crash" */
  it("checks an answer nested 10,000 levels deep under a free-form field without throwing", () => {
    const answers = InstantEvalJsonSchemaAnswerService.create();
    let deep: unknown = [];
    for (let level = 1; level < 10_000; level++) deep = [deep];
    const schema = { type: "object", properties: { free: {} } };

    expect(() => answers.checkAnswerInput({ schema, input: { free: deep } })).not.toThrow();
  });

  /** @scenario "A schema nested deeper than the size limits allow is refused, not a crash" */
  it("finds a schema 10,000 levels deep unsendable without throwing", () => {
    const answers = InstantEvalJsonSchemaAnswerService.create();

    expect(answers.isSendable(chain(10_000))).toBe(false);
  });
});
