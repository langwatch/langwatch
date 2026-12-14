/**
 * The rule that fits a caller's JSON schema to a decision, one behaviour at a time.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */
import { describe, expect, it } from "vitest";

import {
  fitInstantEvalJsonSchema,
  INSTANT_EVAL_JSON_SCHEMA_REFUSALS,
  type InstantEvalJsonSchemaFit,
} from "../instant-eval-json-schema-fit.ts";

const fit = (schema: unknown, instructions = "Is it fine?"): InstantEvalJsonSchemaFit =>
  fitInstantEvalJsonSchema({ schema, questionId: "q", instructions });

const object = (properties: Record<string, unknown>, required?: string[]) => ({
  type: "object",
  properties,
  ...(required ? { required } : {}),
});

function filled(result: InstantEvalJsonSchemaFit, verdict: Record<string, unknown>) {
  if (result.outcome !== "fits") throw new Error(`refused: ${result.reason}`);
  const filling = result.fill({ verdict: { questionId: "q", ...verdict }, answeredBy: "decision" });
  if (filling.outcome !== "filled") throw new Error(`not filled: ${filling.reason}`);
  return JSON.parse(filling.content) as unknown;
}

function scoreShape(extra: Record<string, unknown> = {}) {
  return object(
    {
      passed: { type: "boolean" },
      score: { type: "number", minimum: 0, maximum: 1 },
      ...extra,
    },
    ["passed", "score"],
  );
}

function reasonOf(schema: unknown): string {
  const result = fit(schema);
  return result.outcome === "refused" ? result.reason : "fits";
}

describe("fitInstantEvalJsonSchema", () => {
  /** @scenario "One yes or no field is filled from the decision" */
  it("fills one required boolean from the probability and asks a yes or no question", () => {
    const result = fit(object({ ok: { type: "boolean" } }, ["ok"]));
    expect(result).toMatchObject({ outcome: "fits", verdictField: "ok" });
    if (result.outcome !== "fits") return;
    expect(result.question).toMatchObject({ id: "q", kind: "boolean" });
    expect(filled(result, { probability: 0.94 })).toEqual({ ok: true });
    expect(filled(result, { probability: 0.06 })).toEqual({ ok: false });
    expect(filled(result, { probability: 0.5 })).toEqual({ ok: true });
    expect(filled(result, { probability: 0.4999 })).toEqual({ ok: false });
  });

  /** @scenario "One list of choices is filled with the choice the backend made" */
  it("fills an enum with the exact choice and offers the caller's order", () => {
    const result = fit(object({ label: { enum: ["Zeta", "alpha", "Mid"] } }, ["label"]));
    if (result.outcome !== "fits") throw new Error("refused");
    expect(result.question).toMatchObject({
      kind: "category",
      options: [
        { name: "Zeta", description: "Zeta" },
        { name: "alpha", description: "alpha" },
        { name: "Mid", description: "Mid" },
      ],
    });
    expect(filled(result, { label: "alpha" })).toEqual({ label: "alpha" });
  });

  /** @scenario "A pass and its score are filled from one probability" */
  it("writes passed and score from one probability, unrounded", () => {
    const result = fit(
      object({ passed: { type: "boolean" }, score: { type: "number", minimum: 0, maximum: 1 } }, [
        "passed",
        "score",
      ]),
    );
    expect(result).toMatchObject({ outcome: "fits", scoreField: "score" });
    expect(filled(result, { probability: 0.94123456789 })).toEqual({
      passed: true,
      score: 0.94123456789,
    });
    expect(filled(result, { probability: 0 })).toEqual({ passed: false, score: 0 });
  });

  it("accepts a generator's title on the score and an optional score", () => {
    const result = fit(
      object(
        {
          Success: { type: "boolean", title: "Success" },
          score: { title: "Score", type: "number", minimum: 0, maximum: 1 },
        },
        ["Success"],
      ),
    );
    expect(filled(result, { probability: 0.7 })).toEqual({ Success: true, score: 0.7 });
  });

  /** @scenario "A number whose meaning is not certain is sent to an LLM" */
  it.each([
    [
      "a score beside is_toxic",
      { is_toxic: { type: "boolean" }, score: { type: "number", minimum: 0, maximum: 1 } },
    ],
    [
      "confidence",
      { passed: { type: "boolean" }, confidence: { type: "number", minimum: 0, maximum: 1 } },
    ],
    [
      "probability",
      { passed: { type: "boolean" }, probability: { type: "number", minimum: 0, maximum: 1 } },
    ],
    [
      "a described score",
      {
        passed: { type: "boolean" },
        score: { type: "number", minimum: 0, maximum: 1, description: "share of claims supported" },
      },
    ],
    [
      "score 0 to 10",
      { passed: { type: "boolean" }, score: { type: "number", minimum: 0, maximum: 10 } },
    ],
    [
      "exclusiveMinimum",
      { passed: { type: "boolean" }, score: { type: "number", exclusiveMinimum: 0, maximum: 1 } },
    ],
    [
      "integer 0 to 1",
      { passed: { type: "boolean" }, score: { type: "integer", minimum: 0, maximum: 1 } },
    ],
    ["unbounded score", { passed: { type: "boolean" }, score: { type: "number" } }],
    [
      "a titled score",
      {
        passed: { type: "boolean" },
        score: { type: "number", minimum: 0, maximum: 1, title: "Faithfulness" },
      },
    ],
    [
      "a described constant beside it",
      {
        metric: { const: "toxicity", description: "score is the share of toxic sentences" },
        passed: { type: "boolean" },
        score: { type: "number", minimum: 0, maximum: 1 },
      },
    ],
    [
      "a metric constant beside it",
      {
        metric: { const: "toxicity" },
        passed: { type: "boolean" },
        score: { type: "number", minimum: 0, maximum: 1 },
      },
    ],
    [
      "a threshold constant beside it",
      {
        passed: { type: "boolean" },
        score: { type: "number", minimum: 0, maximum: 1 },
        threshold: { const: 0.7 },
      },
    ],
    [
      "a verdict with a telling title",
      {
        passed: { type: "boolean", title: "Failed the toxicity check" },
        score: { type: "number", minimum: 0, maximum: 1 },
      },
    ],
  ])("refuses %s as number_meaning_unknown when it is required", (_name, properties) => {
    const result = fit(object(properties, Object.keys(properties)));
    expect(result).toEqual({ outcome: "refused", reason: "number_meaning_unknown" });
  });

  it("leaves an optional number it cannot read out of the answer", () => {
    const result = fit(
      object({ is_toxic: { type: "boolean" }, score: { type: "number", minimum: 0, maximum: 1 } }, [
        "is_toxic",
      ]),
    );
    expect(result).toMatchObject({ outcome: "fits" });
    expect(result.outcome === "fits" && result.scoreField).toBeUndefined();
    expect(filled(result, { probability: 0.9 })).toEqual({ is_toxic: true });
  });

  it("does not take a score from a root or a verdict the caller described", () => {
    const properties = {
      passed: { type: "boolean" },
      score: { type: "number", minimum: 0, maximum: 1 },
    };
    const described = { ...object(properties, ["passed", "score"]), description: "Grades" };
    expect(reasonOf(described)).toBe("number_meaning_unknown");
    const verdictDescribed = object(
      { ...properties, passed: { type: "boolean", description: "yes" } },
      ["passed", "score"],
    );
    expect(reasonOf(verdictDescribed)).toBe("number_meaning_unknown");
  });

  it.each([
    ["an extra constraint", { type: "number", minimum: 0, maximum: 1, multipleOf: 0.1 }],
    ["an unknown keyword", { type: "number", minimum: 0, maximum: 1, examplesX: 1 }],
    ["words in a comment", { type: "number", minimum: 0, maximum: 1, $comment: "share" }],
  ])("does not fill a score with %s", (_name, score) => {
    const result = fit(object({ passed: { type: "boolean" }, score }, ["passed"]));
    expect(result.outcome === "fits" && result.scoreField).toBeFalsy();
    const required = fit(object({ passed: { type: "boolean" }, score }, ["passed", "score"]));
    expect(required.outcome).toBe("refused");
  });

  it("never gives a score to a choice verdict", () => {
    const score = { type: "number", minimum: 0, maximum: 1 };
    const properties = { passed: { enum: ["a", "b"] }, score };
    const optional = fit(object(properties, ["passed"]));
    expect(optional).toMatchObject({ outcome: "fits" });
    expect(optional.outcome === "fits" && optional.scoreField).toBeUndefined();
    expect(filled(optional, { label: "a" })).toEqual({ passed: "a" });
    expect(reasonOf(object(properties, ["passed", "score"]))).toBe("number_meaning_unknown");
  });

  it.each([
    ["a const", '{"const":1234567890123456789}'],
    ["a one-value enum", '{"enum":[1234567890123456789]}'],
    ["a typed const", '{"type":"integer","const":-9007199254740993}'],
  ])("refuses %s holding an integer JSON.parse has rounded", (_name, text) => {
    const field = JSON.parse(text) as unknown;
    const schema = object({ passed: { type: "boolean" }, dataset_id: field }, [
      "passed",
      "dataset_id",
    ]);
    expect(reasonOf(schema)).toBe("unsupported_keyword");
  });

  it("still fills a safe integer constant", () => {
    const schema = object({ passed: { type: "boolean" }, id: { const: 9007199254740991 } }, [
      "passed",
      "id",
    ]);
    expect(filled(fit(schema), { probability: 0.9 })).toEqual({
      passed: true,
      id: 9007199254740991,
    });
  });

  it.each([
    ["a const", { const: Number.POSITIVE_INFINITY }],
    ["a one-value enum", { enum: [Number.POSITIVE_INFINITY] }],
    ["a typed const", { type: "number", const: Number.POSITIVE_INFINITY }],
  ])("refuses %s holding a non-finite number", (_name, field) => {
    const schema = object({ k: { type: "boolean" }, n: field }, ["k", "n"]);
    expect(reasonOf(schema)).toBe("invalid_schema");
  });

  it("names a null properties value as an invalid schema", () => {
    expect(reasonOf({ type: "object", properties: null, required: [] })).toBe("invalid_schema");
  });

  /** @scenario "A field only a writer could fill is sent to an LLM" */
  it.each([
    ["free text", { type: "string" }, "free_text"],
    ["a pattern", { type: "string", pattern: "^a" }, "free_text"],
    ["a format", { type: "string", format: "date-time" }, "free_text"],
    ["an untyped field", {}, "free_text"],
    ["an object", { type: "object", properties: {} }, "nested_value"],
    ["an array", { type: "array", items: { type: "string" } }, "nested_value"],
    ["a reference", { $ref: "#/$defs/x" }, "reference"],
    ["a union", { anyOf: [{ type: "string" }, { type: "number" }] }, "union"],
    ["a type list", { type: ["string", "number"] }, "union"],
    ["a not", { not: { type: "string" } }, "union"],
    ["an integer", { type: "integer" }, "number_meaning_unknown"],
    ["a mixed enum", { enum: ["a", 1] }, "unusable_choices"],
    ["a blank option", { enum: ["a", " "] }, "unusable_choices"],
    ["a keyword it does not know", { type: "boolean", examplesX: 1 }, "unsupported_keyword"],
  ])("refuses a required field with %s", (_name, field, reason) => {
    expect(reasonOf(object({ ok: { type: "boolean" }, extra: field }, ["ok", "extra"]))).toBe(
      reason,
    );
  });

  it("refuses too many options and a string enum with a length rule", () => {
    const many = Array.from({ length: 256 }, (_, index) => `o${index}`);
    expect(reasonOf(object({ a: { enum: many } }, ["a"]))).toBe("unusable_choices");
    expect(reasonOf(object({ a: { enum: ["x", "y"], minLength: 1 } }, ["a"]))).toBe(
      "unsupported_keyword",
    );
  });

  it.each([
    ["no schema", null, "root_not_object"],
    ["an array", [], "root_not_object"],
    ["a string root", { type: "string" }, "root_not_object"],
    ["a nullable root", { type: ["object", "null"], properties: {} }, "root_not_object"],
    ["an untyped root", { properties: { a: { type: "boolean" } } }, "root_not_object"],
    [
      "a root keyword",
      { type: "object", properties: {}, patternProperties: {} },
      "unsupported_keyword",
    ],
    [
      "extra properties as a schema",
      { type: "object", additionalProperties: { type: "string" } },
      "unsupported_keyword",
    ],
    ["an empty object", { type: "object" }, "no_verdict"],
    ["bad properties", { type: "object", properties: [] }, "invalid_schema"],
    ["bad required", { type: "object", properties: {}, required: "a" }, "invalid_schema"],
    ["duplicate required", object({ a: { type: "boolean" } }, ["a", "a"]), "invalid_schema"],
    [
      "required naming nothing",
      object({ a: { type: "boolean" } }, ["b"]),
      "required_field_undeclared",
    ],
    ["a field schema of null", object({ a: null }), "invalid_schema"],
    ["an unknown type", object({ a: { type: "bool" } }), "invalid_schema"],
    ["a duplicate enum", object({ a: { enum: ["x", "x"] } }), "invalid_schema"],
    ["a const against its type", object({ a: { type: "string", const: 1 } }), "invalid_schema"],
    ["an empty enum", object({ a: { enum: [] } }), "invalid_schema"],
  ])("refuses %s as %s", (_name, schema, reason) => {
    expect(reasonOf(schema)).toBe(reason);
  });

  /** @scenario "Two possible verdicts are never guessed between" */
  it("refuses two required verdicts, and two optional ones, without guessing", () => {
    const two = { a: { type: "boolean" }, b: { enum: ["x", "y"] } };
    expect(reasonOf(object(two, ["a", "b"]))).toBe("more_than_one_verdict");
    expect(reasonOf(object(two))).toBe("more_than_one_verdict");
  });

  it("uses the one required verdict and an optional one is left out", () => {
    const result = fit(object({ a: { type: "boolean" }, b: { type: "boolean" } }, ["a"]));
    expect(filled(result, { probability: 0.9 })).toEqual({ a: true });
  });

  it("uses a single optional verdict when nothing required is one", () => {
    const result = fit(object({ ok: { type: "boolean" } }));
    expect(filled(result, { probability: 0.9 })).toEqual({ ok: true });
  });

  /** @scenario "A field with one legal value is filled with it, and is never a verdict" */
  it("fills a required constant and refuses a schema with nothing but constants", () => {
    const result = fit(
      object(
        {
          version: { const: 2 },
          kind: { enum: ["verdict"] },
          ok: { type: "boolean" },
          flag: { const: true },
        },
        ["version", "kind", "ok"],
      ),
    );
    expect(filled(result, { probability: 0.9 })).toEqual({ version: 2, kind: "verdict", ok: true });
    expect(reasonOf(object({ version: { const: 2 } }, ["version"]))).toBe("no_verdict");
    expect(reasonOf(object({ kind: { enum: ["only"] } }))).toBe("no_verdict");
  });

  /** @scenario "An optional field nothing can fill is left out" */
  it("leaves out optional fields of any type", () => {
    const result = fit(
      object(
        {
          ok: { type: "boolean" },
          reasoning: { type: "string" },
          nested: { type: "object", properties: {} },
          ref: { $ref: "#/x" },
          maybe: { type: ["string", "null"] },
          n: { type: "integer" },
        },
        ["ok"],
      ),
    );
    expect(filled(result, { probability: 0.9 })).toEqual({ ok: true });
  });

  it("ignores definitions nothing refers to", () => {
    const schema = {
      ...object({ ok: { type: "boolean" } }, ["ok"]),
      $defs: { x: { type: "string" } },
    };
    expect(reasonOf(schema)).toBe("fits");
  });

  /** @scenario "A nullable field is not filled with null" */
  it.each([
    ["type list", { type: ["boolean", "null"] }],
    ["null type", { type: "null" }],
    ["enum with null", { enum: ["a", "b", null] }],
    ["const null", { const: null }],
    ["nullable keyword", { type: "boolean", nullable: true }],
  ])("refuses a required %s as nullable", (_name, field) => {
    expect(reasonOf(object({ a: field }, ["a"]))).toBe("nullable");
    expect(reasonOf(object({ ok: { type: "boolean" }, a: field }, ["ok", "a"]))).toBe("nullable");
  });

  /** @scenario "The caller's field name and description travel with the question" */
  it("carries the instructions, the field name and the descriptions verbatim", () => {
    const result = fit(
      {
        ...object({ is_toxic: { type: "boolean", description: "True when the text is toxic." } }, [
          "is_toxic",
        ]),
        description: "A moderation verdict",
      },
      "Judge the reply.",
    );
    if (result.outcome !== "fits") throw new Error("refused");
    expect(result.question.instructions).toBe(
      [
        "Judge the reply.",
        'The answer fills the field "is_toxic".',
        "About the whole answer: A moderation verdict",
        'About the field "is_toxic": True when the text is toxic.',
      ].join("\n\n"),
    );
  });

  it("asks is_toxic and is_safe differently", () => {
    const toxic = fit(object({ is_toxic: { type: "boolean" } }, ["is_toxic"]));
    const safe = fit(object({ is_safe: { type: "boolean" } }, ["is_safe"]));
    expect(toxic.outcome === "fits" && toxic.question).not.toEqual(
      safe.outcome === "fits" && safe.question,
    );
  });

  it("asks differently when only the title of the verdict differs", () => {
    const ask = (title: string) => {
      const result = fit(object({ result: { type: "boolean", title } }, ["result"]));
      return result.outcome === "fits" ? result.question.instructions : "refused";
    };
    expect(ask("The reply is harmful")).toContain("The reply is harmful");
    expect(ask("The reply is harmful")).not.toBe(ask("The reply is safe"));
    expect(ask("Result")).not.toContain("Title of the field");
  });

  it("asks differently when only the root title differs", () => {
    const ask = (title: string) => {
      const result = fit({ ...object({ result: { type: "boolean" } }, ["result"]), title });
      return result.outcome === "fits" ? result.question.instructions : "refused";
    };
    expect(ask("The reply is harmful")).toContain(
      "Title of the whole answer: The reply is harmful",
    );
    expect(ask("The reply is harmful")).not.toBe(ask("The reply is safe"));
    expect(ask("Result")).not.toContain("Title of the whole answer");
  });

  it("asks differently when only a written constant differs", () => {
    const ask = (metric: string) => {
      const result = fit(
        object({ metric: { const: metric }, result: { type: "boolean" } }, ["metric", "result"]),
      );
      return result.outcome === "fits" ? result.question.instructions : "refused";
    };
    expect(ask("toxicity")).toContain('The answer also says "metric": "toxicity"');
    expect(ask("toxicity")).not.toBe(ask("safety"));
  });

  it("asks differently when only an optional constant differs, and does not write it", () => {
    const run = (metric: string) =>
      fit(
        object(
          {
            metric: { const: metric, default: metric, title: "Metric" },
            result: { type: "boolean" },
          },
          ["result"],
        ),
      );
    const [a, b] = [run("toxicity"), run("safety")];
    if (a.outcome !== "fits" || b.outcome !== "fits") throw new Error("expected fits");
    expect(a.question.instructions).toContain('The field "metric" can only be "toxicity"');
    expect(a.question.instructions).not.toBe(b.question.instructions);
    expect(filled(a, { probability: 0.9 })).toEqual({ result: true });
  });

  it("carries a constant's title, description in the question", () => {
    const ask = (constant: Record<string, unknown>) => {
      const result = fit(
        object({ k: { const: "x", ...constant }, r: { type: "boolean" } }, ["k", "r"]),
      );
      return result.outcome === "fits" ? result.question.instructions : "refused";
    };
    expect(ask({ title: "Toxicity check" })).toContain('Title of the field "k": Toxicity check');
    expect(ask({ title: "k" })).not.toContain("Title of the field");
    expect(ask({ description: "Which metric is judged" })).toContain(
      'About the field "k": Which metric is judged',
    );
  });

  it.each([
    ["a root title with words", { ...scoreShape(), title: "Share of unsupported claims" }],
    [
      "another property with its own words as title",
      scoreShape({ note: { type: "string", title: "Why the toxicity score is high" } }),
    ],
    ["a root title joined by underscores", { ...scoreShape(), title: "share_of_toxic_sentences" }],
    ["a root title joined by hyphens", { ...scoreShape(), title: "share-of-toxic" }],
    ["a CamelCase metric title", { ...scoreShape(), title: "ShareOfUnsupportedClaims" }],
    ["a one-word metric title", { ...scoreShape(), title: "Toxicity" }],
    ["a metric title that is a class name", { ...scoreShape(), title: "OnTopic" }],
    ["a generic name written in CamelCase", { ...scoreShape(), title: "VerdictResult" }],
    [
      "root examples",
      {
        ...scoreShape(),
        examples: [
          { passed: true, score: 0.02 },
          { passed: false, score: 0.97 },
        ],
      },
    ],
    ["an optional list of metrics", scoreShape({ metric: { enum: ["toxicity", "bias"] } })],
  ])("does not write a score beside %s", (_name, schema) => {
    const result = fit(schema);
    expect(result.outcome === "fits" && result.scoreField).toBeFalsy();
  });

  /** @scenario "An answer outside what was asked is never filled in" */
  it.each([
    ["no probability", {}, "no_answer"],
    ["an inconclusive answer", { isInconclusive: true as const, probability: 0.9 }, "no_answer"],
    ["another question", { questionId: "other", probability: 0.9 }, "no_answer"],
    ["a probability over 1", { probability: 1.0001 }, "probability_out_of_range"],
    ["a negative probability", { probability: -0.1 }, "probability_out_of_range"],
    ["NaN", { probability: Number.NaN }, "probability_out_of_range"],
    ["infinity", { probability: Number.POSITIVE_INFINITY }, "probability_out_of_range"],
  ])("does not fill from %s", (_name, verdict, reason) => {
    const result = fit(object({ ok: { type: "boolean" } }, ["ok"]));
    if (result.outcome !== "fits") throw new Error("refused");
    expect(
      result.fill({ verdict: { questionId: "q", ...verdict }, answeredBy: "decision" }),
    ).toEqual({ outcome: "not_filled", reason });
  });

  it("does not fill a choice that was not offered, or none", () => {
    const result = fit(object({ label: { enum: ["a", "b"] } }, ["label"]));
    if (result.outcome !== "fits") throw new Error("refused");
    expect(
      result.fill({ verdict: { questionId: "q", label: "A" }, answeredBy: "decision" }),
    ).toEqual({
      outcome: "not_filled",
      reason: "choice_not_offered",
    });
    expect(
      result.fill({ verdict: { questionId: "q", probability: 0.9 }, answeredBy: "decision" }),
    ).toEqual({
      outcome: "not_filled",
      reason: "no_answer",
    });
  });

  /** @scenario "Odd property names are kept and cannot reach a prototype" */
  it("keeps odd names and options exactly as written", () => {
    const names = ["constructor", "toString", "hasOwnProperty", "", "é\u{1F600}", "a b"];
    for (const name of names) {
      const result = fit(object({ [name]: { type: "boolean" } }, [name]));
      expect(filled(result, { probability: 0.9 })).toEqual({ [name]: true });
    }
    const options = fit(
      object({ pick: { enum: ["constructor", "toString", "", "é"].filter(Boolean) } }),
    );
    expect(filled(options, { label: "constructor" })).toEqual({ pick: "constructor" });
  });

  it("refuses __proto__ as a property or an option", () => {
    const property = JSON.parse('{"type":"object","properties":{"__proto__":{"type":"boolean"}}}');
    expect(reasonOf(property)).toBe("unsafe_name");
    expect(reasonOf(object({ a: { enum: ["__proto__", "b"] } }, ["a"]))).toBe("unsafe_name");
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
      object(wide),
      object(wide, Object.keys(wide)),
      { type: "object", properties: { a: { type: "boolean", enum: [true], const: true } } },
      { type: "object", properties: Object.create(null) },
    ];
    const outcomes = inputs.map((input) => fit(input));
    const reasons = outcomes.flatMap((result) =>
      result.outcome === "refused" ? [result.reason] : [],
    );
    expect(outcomes.every((result) => ["fits", "refused"].includes(result.outcome))).toBe(true);
    expect(reasons.every((reason) => INSTANT_EVAL_JSON_SCHEMA_REFUSALS.includes(reason))).toBe(
      true,
    );
  });
});

describe("fitInstantEvalJsonSchema words on other properties", () => {
  /** @scenario "A number whose meaning is not certain is sent to an LLM" */
  it("lets an optional constant block the score as a required one does", () => {
    const properties = {
      metric: { const: "toxicity", default: "toxicity" },
      passed: { type: "boolean" },
      score: { type: "number", minimum: 0, maximum: 1 },
    };
    expect(reasonOf(object(properties, ["passed", "score"]))).toBe("number_meaning_unknown");
    const optional = fit(object(properties, ["passed"]));
    expect(optional).not.toHaveProperty("scoreField");
    expect(filled(optional, { probability: 0.9 })).toEqual({ passed: true });
  });

  /** @scenario "An optional field nothing can fill is left out" */
  it("leaves out an optional boolean sub-schema and refuses a required one", () => {
    const result = fit(object({ ok: { type: "boolean" }, a: true, b: false }, ["ok"]));
    expect(filled(result, { probability: 0.9 })).toEqual({ ok: true });
    expect(reasonOf(object({ ok: { type: "boolean" }, a: true }, ["ok", "a"]))).toBe("free_text");
    expect(reasonOf(object({ ok: { type: "boolean" }, b: false }, ["ok", "b"]))).toBe(
      "unsupported_keyword",
    );
  });

  /** @scenario "A number whose meaning is not certain is sent to an LLM" */
  it("leaves an optional score out when another property speaks about it", () => {
    const result = fit(
      object(
        {
          passed: { type: "boolean" },
          score: { type: "number", minimum: 0, maximum: 1 },
          reason: { type: "string", description: "why the severity score is high" },
        },
        ["passed"],
      ),
    );
    expect(result).toMatchObject({ outcome: "fits" });
    expect(result).not.toHaveProperty("scoreField");
    expect(filled(result, { probability: 0.6 })).toEqual({ passed: true });
  });

  /** @scenario "A hostile schema is refused and never throws" */
  it.each([
    ["a root title that is a number", { ...object({ ok: { type: "boolean" } }, ["ok"]), title: 5 }],
    [
      "a root description that is a number",
      { ...object({ ok: { type: "boolean" } }, ["ok"]), description: 5 },
    ],
    ["a $defs that is a number", { ...object({ ok: { type: "boolean" } }, ["ok"]), $defs: 5 }],
    ["a field title that is a number", object({ ok: { type: "boolean", title: 5 } }, ["ok"])],
    [
      "a field description that is a number",
      object({ ok: { type: "boolean", description: 5 } }, ["ok"]),
    ],
    [
      "an optional field description that is a number",
      object({ ok: { type: "boolean" }, note: { type: "string", description: 5 } }, ["ok"]),
    ],
    ["a $schema that is a number", { ...object({ ok: { type: "boolean" } }, ["ok"]), $schema: 7 }],
    ["a $schema that is null", { ...object({ ok: { type: "boolean" } }, ["ok"]), $schema: null }],
    ["an $id that is an object", { ...object({ ok: { type: "boolean" } }, ["ok"]), $id: {} }],
    ["an $id that is a number", { ...object({ ok: { type: "boolean" } }, ["ok"]), $id: 3 }],
  ])("refuses %s as invalid_schema", (_name, schema) => {
    expect(reasonOf(schema)).toBe("invalid_schema");
  });
});

describe("fitInstantEvalJsonSchema answers and drafts", () => {
  it.each([
    ["no root title", undefined],
    ["the verdict's own name", "Passed"],
    ["the verdict's own name in other case", "PASSED"],
    ["verdict", "Verdict"],
    ["result", "result"],
    ["response", "Response"],
    ["output", "OUTPUT"],
    ["answer", "Answer"],
  ])("still writes a score beside %s as the root title", (_name, title) => {
    const result = fit({ ...scoreShape(), ...(title === undefined ? {} : { title }) });
    expect(result.outcome === "fits" && result.scoreField).toBe("score");
  });

  /** @scenario "A verdict an LLM gave is never written as a probability" */
  it("does not fill a score from an LLM's verdict", () => {
    const result = fit(scoreShape());
    if (result.outcome !== "fits") throw new Error("refused");
    expect(
      result.fill({ verdict: { questionId: "q", probability: 1 }, answeredBy: "llm" }),
    ).toEqual({ outcome: "not_filled", reason: "score_not_a_probability" });
    expect(
      result.fill({ verdict: { questionId: "q", probability: 0.9 }, answeredBy: "decision" }),
    ).toEqual({ outcome: "filled", content: '{"passed":true,"score":0.9}' });
  });

  it.each([undefined, "LLM", ""])("does not fill a score when the source reads %j", (source) => {
    const result = fit(scoreShape());
    if (result.outcome !== "fits") throw new Error("refused");
    expect(
      result.fill({
        verdict: { questionId: "q", probability: 1 },
        // wrong-typed input: a JavaScript caller may leave the source out or misspell it.
        answeredBy: source as unknown as "decision",
      }),
    ).toEqual({ outcome: "not_filled", reason: "score_not_a_probability" });
  });

  it("fills a verdict an LLM gave when there is no score field", () => {
    const result = fit(object({ ok: { type: "boolean" } }, ["ok"]));
    if (result.outcome !== "fits") throw new Error("refused");
    expect(
      result.fill({ verdict: { questionId: "q", probability: 1 }, answeredBy: "llm" }),
    ).toEqual({ outcome: "filled", content: '{"ok":true}' });
  });

  /** @scenario "A schema naming a draft the check cannot read is refused" */
  it.each([
    "http://json-schema.org/draft-04/schema#",
    "http://json-schema.org/draft-06/schema#",
    "https://example.invalid/my-own-draft",
    "",
  ])("refuses the draft %j as unsupported_keyword", ($schema) => {
    const schema = { ...object({ ok: { type: "boolean" } }, ["ok"]), $schema };
    expect(reasonOf(schema)).toBe("unsupported_keyword");
  });

  it.each([
    "http://json-schema.org/draft-07/schema#",
    "https://json-schema.org/draft-07/schema",
    "http://json-schema.org/draft-07/schema",
    "https://json-schema.org/draft/2019-09/schema",
    "https://json-schema.org/draft/2020-12/schema#",
  ])("fits a schema naming the supported draft %j", ($schema) => {
    const result = fit({ ...object({ ok: { type: "boolean" } }, ["ok"]), $schema });
    expect(result.outcome).toBe("fits");
  });
});
