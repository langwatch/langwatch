/**
 * What the rule writes: the fields it fills, the ones it leaves out, and the answers it refuses.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */
import { describe, expect, it } from "vitest";

import { schemaRule } from "./support/json-schema-fit.test-fakes.ts";

const { polite, chance, object, fits, reasonOf, filled } = schemaRule;

describe("given a schema a decision can fill", () => {
  /** @scenario "One yes or no field is filled from the decision" */
  it("fills one required boolean from the probability and asks a yes or no question", () => {
    const result = fits(object({ ok: polite }, ["ok"]));
    expect(result.verdictField).toBe("ok");
    expect(result.question).toMatchObject({ id: "q", kind: "boolean" });
    expect(filled(result, { probability: 0.94 })).toEqual({ ok: true });
    expect(filled(result, { probability: 0.06 })).toEqual({ ok: false });
    expect(filled(result, { probability: 0.5 })).toEqual({ ok: true });
    expect(filled(result, { probability: 0.4999 })).toEqual({ ok: false });
  });

  /** @scenario "One list of choices is filled with the choice the backend made" */
  it("fills an enum with the exact choice and offers the caller's order", () => {
    const result = fits(object({ label: { enum: ["Zeta", "alpha", "Mid"] } }, ["label"]));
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

  it("fills a single optional verdict when nothing required is one", () => {
    expect(filled(fits(object({ ok: polite })), { probability: 0.9 })).toEqual({ ok: true });
  });

  /** @scenario "A field with one legal value is filled with it, and is never a verdict" */
  it("fills a required constant and refuses a schema with nothing but constants", () => {
    const result = fits(
      object(
        {
          version: { const: 2 },
          kind: { enum: ["verdict"] },
          whole: { type: "integer", enum: [3] },
          ok: polite,
          flag: { const: true },
        },
        ["version", "kind", "whole", "ok"],
      ),
    );
    expect(filled(result, { probability: 0.9 })).toEqual({
      version: 2,
      kind: "verdict",
      whole: 3,
      ok: true,
    });
    expect(reasonOf(object({ version: { const: 2 } }, ["version"]))).toBe("no_verdict");
    expect(reasonOf(object({ kind: { enum: ["only"] } }))).toBe("no_verdict");
  });

  it("fills the largest safe integer constant as it is", () => {
    const schema = object({ ok: polite, id: { const: 9007199254740991 } }, ["ok", "id"]);
    expect(filled(fits(schema), { probability: 0.9 })).toEqual({ ok: true, id: 9007199254740991 });
  });

  /** @scenario "An optional field nothing can fill is left out" */
  it.each([
    ["text", { type: "string" }],
    ["titled text", { type: "string", title: "Note" }],
    ["text or null", { type: ["string", "null"] }],
    ["text or null as a union", { anyOf: [{ type: "string" }, { type: "null" }], default: null }],
    ["text or a number", { type: ["string", "number"] }],
    ["null alone", { type: "null" }],
    ["a list of text", { type: "array", items: { type: "string" } }],
    ["a bare list", { type: "array" }],
    ["a bare object", { type: "object" }],
    ["an integer", { type: "integer" }],
    ["a bounded number", { type: "number", minimum: 0, maximum: 10 }],
    ["anything", {}],
    ["a field that allows everything", true],
    ["a field that allows nothing", false],
    ["another boolean", { type: "boolean" }],
    ["another list of choices", { enum: ["yes", "no"] }],
    ["a constant with its own value as the default", { const: "x", default: "x" }],
  ])("leaves out %s", (_name, note) => {
    const result = fits(object({ ok: polite, note }, ["ok"]));
    expect(filled(result, { probability: 0.9 })).toEqual({ ok: true });
  });

  /** @scenario "Odd property names are kept and cannot reach a prototype" */
  it("keeps odd property names and options exactly as written", () => {
    for (const name of ["constructor", "toString", "hasOwnProperty", "", "é\u{1F600}", "a b"]) {
      const result = fits(object({ [name]: polite }, [name]));
      expect(filled(result, { probability: 0.9 })).toEqual({ [name]: true });
    }
    const options = fits(object({ label: { enum: ["constructor", "toString", "valueOf"] } }));
    expect(filled(options, { label: "constructor" })).toEqual({ label: "constructor" });
  });

  it("takes an empty property name and refuses an empty option", () => {
    expect(reasonOf(object({ "": polite }, [""]))).toBe("fits");
    expect(reasonOf(object({ label: { enum: ["", "polite"] } }, ["label"]))).toBe(
      "unusable_choices",
    );
  });
});

describe("given a number beside the verdict", () => {
  /** @scenario "A number is filled only when the caller calls it the probability of the verdict" */
  it.each([
    ["score", 'The probability that "ok" is true.'],
    ["confidence", "Probability that ok is true"],
    ["p", "the probability that `ok` is true."],
  ])("writes the probability into %s, unrounded, when its description says so", (name, words) => {
    const number = { ...chance, description: words };
    const result = fits(object({ ok: polite, [name]: number }, ["ok", name]));
    expect(result.scoreField).toBe(name);
    expect(filled(result, { probability: 0.94123456789 })).toEqual({
      ok: true,
      [name]: 0.94123456789,
    });
    expect(filled(result, { probability: 0 })).toEqual({ ok: false, [name]: 0 });
  });

  it("writes an optional probability too", () => {
    const result = fits(object({ ok: polite, score: chance }, ["ok"]));
    expect(filled(result, { probability: 0.7 })).toEqual({ ok: true, score: 0.7 });
  });

  /** @scenario "A number whose meaning is not certain is sent to an LLM" */
  it.each([
    ["no description", { type: "number", minimum: 0, maximum: 1 }],
    ["another meaning", { ...chance, description: "The share of claims supported." }],
    ["the probability of another field", { ...chance, description: "Probability that x is true" }],
    ["the opposite probability", { ...chance, description: 'Probability that "ok" is false' }],
    ["more said after it", { ...chance, description: `${chance.description} Out of ten.` }],
    ["a title of its own", { ...chance, title: "Share of claims" }],
    ["a range up to 10", { ...chance, maximum: 10 }],
    ["a range from -1", { ...chance, minimum: -1 }],
    ["no lower bound", { type: "number", maximum: 1, description: chance.description }],
    ["no upper bound", { type: "number", minimum: 0, description: chance.description }],
    ["whole numbers only", { ...chance, type: "integer" }],
  ])("does not read a number with %s", (_name, score) => {
    expect(reasonOf(object({ ok: polite, score }, ["ok", "score"]))).toBe("number_meaning_unknown");
    const optional = fits(object({ ok: polite, score }, ["ok"]));
    expect(optional).not.toHaveProperty("scoreField");
    expect(filled(optional, { probability: 0.9 })).toEqual({ ok: true });
  });

  it.each([
    ["an exclusive bound", { type: "number", exclusiveMinimum: 0, maximum: 1 }],
    ["a step", { ...chance, multipleOf: 0.1 }],
  ])("refuses a number with %s, required or not", (_name, score) => {
    for (const required of [["ok", "score"], ["ok"]]) {
      expect(reasonOf(object({ ok: polite, score }, required))).toBe("number_meaning_unknown");
    }
  });

  it("gives no probability to a choice, and fills only one number", () => {
    const label = { enum: ["polite", "rude"] };
    const score = { ...chance, description: "The probability that label is true" };
    expect(reasonOf(object({ label, score }, ["label", "score"]))).toBe("number_meaning_unknown");
    expect(reasonOf(object({ ok: polite, a: chance, b: chance }, ["ok", "a", "b"]))).toBe(
      "number_meaning_unknown",
    );
  });

  /** @scenario "A number whose meaning is not certain is sent to an LLM" */
  it.each([
    ["nothing else", {}],
    ["a constant with a length rule", { metric: { const: "toxicity", minLength: 1 } }],
    ["choices with a length rule", { metric: { enum: ["toxicity", "bias"], minLength: 1 } }],
    ["a constant", { metric: { const: "toxicity" } }],
    ["choices", { metric: { enum: ["toxicity", "bias"] } }],
  ])("never writes an undescribed score beside %s", (_name, extra) => {
    const score = { type: "number", minimum: 0, maximum: 1 };
    const schema = object({ passed: polite, score, ...extra }, ["passed", "score"]);
    expect(reasonOf(schema)).toMatch(/^(number_meaning_unknown|unsupported_keyword)$/);
  });
});

describe("given an answer", () => {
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
    const result = fits(object({ ok: polite }, ["ok"]));
    expect(
      result.fill({ verdict: { questionId: "q", ...verdict }, answeredBy: "decision" }),
    ).toEqual({ outcome: "not_filled", reason });
  });

  it.each([
    ["a choice that was not offered", { label: "Polite" }, "choice_not_offered"],
    ["a probability with no choice", { probability: 0.9 }, "no_answer"],
  ])("does not fill from %s", (_name, verdict, reason) => {
    const result = fits(object({ label: { enum: ["polite", "rude"] } }, ["label"]));
    expect(
      result.fill({ verdict: { questionId: "q", ...verdict }, answeredBy: "decision" }),
    ).toEqual({ outcome: "not_filled", reason });
  });

  /** @scenario "A verdict an LLM gave is never written as a probability" */
  it.each(["llm", undefined, "LLM", ""])("writes no probability when %j answered", (source) => {
    const result = fits(object({ ok: polite, score: chance }, ["ok", "score"]));
    const input = { verdict: { questionId: "q", probability: 1 }, answeredBy: source };
    // @ts-expect-error a JavaScript caller may leave the source out or misspell it
    const filling = result.fill(input);
    expect(filling).toEqual({ outcome: "not_filled", reason: "score_not_a_probability" });
  });

  it("writes a verdict an LLM gave when no probability is asked for", () => {
    const result = fits(object({ ok: polite }, ["ok"]));
    expect(
      result.fill({ verdict: { questionId: "q", probability: 1 }, answeredBy: "llm" }),
    ).toEqual({ outcome: "filled", content: '{"ok":true}' });
  });
});
