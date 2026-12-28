/**
 * The check a deployment without an analysis service makes of one text in its own process.
 * Spec: modules/data-privacy/specs/span-pii-redaction.feature
 */
import { compilePiiExceptPatterns } from "@langwatch/redaction/pii";
import { describe, expect, it } from "vitest";

import { type LocalCheckScope, locallyMaskedText } from "../pii-local-check.rules.ts";
import { nestedJsonAround } from "./nested-json.fixture.ts";

const masked = (text: string, scope: Partial<LocalCheckScope> = {}): Promise<string> =>
  locallyMaskedText({
    item: { text, isNameExempt: false },
    scope: { level: "STRICT", ...scope },
    hasNativeFloor: true,
    segmenter: new Intl.Segmenter("zh", { granularity: "word" }),
  });

describe("given a text checked in this process", () => {
  /** @scenario "The check in the process keeps what is not a name or must not be hidden" */
  it.each(["CHAIN", "LLM", "POST"])(
    "keeps %s, a fixed word that is the whole text",
    async (text) => {
      expect(await masked(text)).toBe(text);
    },
  );

  /** @scenario "The check in the process keeps what is not a name or must not be hidden" */
  it("keeps an identifier the rule's exception matches whole, and masks another one", async () => {
    const exceptions = compilePiiExceptPatterns(["004 085 616"]);
    const scope = { entities: ["AU_ACN"], exceptions };

    expect(await masked("acn 004 085 616", scope)).toBe("acn 004 085 616");
    expect(await masked("acn 010 499 966", scope)).toBe("acn [AU_ACN]");
    expect(await masked("acn \\u003004 085 616", scope)).toBe("acn \\u003004 085 616");
    expect(await masked("acn \\u003010 499 966", scope)).toBe("acn [AU_ACN]");
  });

  /** @scenario "The check in the process keeps what is not a name or must not be hidden" */
  it("keeps JSON valid where a mask starts inside a long escape", async () => {
    const text = `{"content":"my name is ${"\\".repeat(9)}u004daria Lopez"}`;

    const cleared = await masked(text);

    expect(cleared).toContain("[PERSON]");
    expect(() => void JSON.parse(cleared)).not.toThrow();
  });

  /** @scenario "The values of a JSON object are checked and its keys are kept" */
  it.each(['Hi, "Julia Brandt": please call.', 'He wrote, "Julia Brandt": yes'])(
    "masks a quoted name after prose and a comma in %s",
    async (text) => {
      expect(await masked(text)).toBe(text.replace("Julia Brandt", "[PERSON]"));
    },
  );

  /** @scenario "The values of a JSON object are checked and its keys are kept" */
  it.each([
    '{"a":1,"Julia Brandt":2}',
    '{"a":{"b":null,"Julia Brandt":2}, "Mia Brandt": []}',
    '{\n  "a": "x",\n  "Julia Brandt": true, "Mia Brandt": 1\n}',
    'rue,"Julia Brandt":2,"Mia Brandt": nul',
  ])("keeps the keys of the JSON %j", async (text) => {
    expect(await masked(text)).toBe(text);
  });

  /** @scenario "The values of a JSON object are checked and its keys are kept" */
  it("masks a person in nested JSON whose other values hold brackets and quotes", async () => {
    const texts = Array.from({ length: 300 }, (_, seed) =>
      nestedJsonAround({ name: "Julia Brandt", seed }),
    );
    const cleared = await Promise.all(texts.map((text) => masked(text)));

    expect(texts.filter((_, index) => /Julia|Brandt/.test(cleared[index] ?? ""))).toEqual([]);
  });

  /** @scenario "A number straight after the words that name it is hidden" */
  it("masks a number its name stands before under Strict, not under a custom rule", async () => {
    const text = String.raw`{"note":"passport number:\n\u00584471902"}`;

    expect(await masked(text)).toBe(String.raw`{"note":"passport number:\n[PERSONAL_ID_NUMBER]"}`);
    expect(await masked(text, { entities: ["PERSON", "LOCATION"] })).toBe(text);
    expect(await masked(text, { level: "ESSENTIAL" })).toBe(text);
    expect(await masked(text, { exceptions: compilePiiExceptPatterns(["X4471902"]) })).toBe(text);
  });

  /** @scenario "A number is hidden by the field name that stands before it" */
  it("keeps JSON valid where the number stands bare, also in JSON inside a string", async () => {
    const inner = JSON.stringify({ policyNumber: 204417734, count: 2 });
    const cleared = await masked(JSON.stringify({ bsn: 111222333, arguments: inner }));

    const parsed = JSON.parse(cleared);
    expect(parsed.bsn).toBe("[NL_BSN]");
    expect(JSON.parse(parsed.arguments)).toEqual({
      policyNumber: "[PERSONAL_ID_NUMBER]",
      count: 2,
    });
  });

  /** @scenario "An IBAN in groups and a labelled citizen service number are hidden" */
  it("masks an IBAN in groups under Strict and under a custom rule that lists it", async () => {
    const text = "over naar NL91 ABNA 0417 1643 00";

    expect(await masked(text)).toBe("over naar [IBAN_CODE]");
    expect(await masked(text, { entities: ["IBAN_CODE"] })).toBe("over naar [IBAN_CODE]");
    expect(await masked(text, { entities: ["CREDIT_CARD"] })).toBe(text);
  });

  /** @scenario "A person and a place beside each other are two findings" */
  it.each([
    ["Julia Brandt in Hamburg", "[PERSON] in Hamburg"],
    ["Julia Brandt from Hamburg", "[PERSON] from Hamburg"],
    ["Marie Dupont à Lyon", "[PERSON] à Lyon"],
    ["Marco Rossi e Milano", "[PERSON] e Milano"],
  ])("masks the whole name in %s under a rule with only people", async (text, expected) => {
    expect(await masked(text, { entities: ["PERSON"] })).toBe(expected);
  });

  /** @scenario "The value of a field for a person's name is hidden, whatever the word" */
  it("masks the value of a name field and of an attribute with such a name", async () => {
    const text = '{"firstName":"April","lastName":"O\'Neill","month":"April"}';
    const item = { text: "Grace", isNameExempt: false, attributeName: "customer.first_name" };

    const cleared = await locallyMaskedText({
      item,
      scope: { level: "STRICT", entities: ["PERSON"] },
      hasNativeFloor: true,
      segmenter: new Intl.Segmenter("zh", { granularity: "word" }),
    });

    expect(await masked(text)).toBe(
      '{"firstName":"[PERSON]","lastName":"[PERSON]","month":"April"}',
    );
    expect(cleared).toBe("[PERSON]");
  });

  /** @scenario "A field for the name of a thing keeps its value" */
  it("keeps the name of a company under an attribute for it, and names in a message", async () => {
    const masked = (text: string) =>
      locallyMaskedText({
        item: { text, isNameExempt: false, attributeName: "customer.company_name" },
        scope: { level: "STRICT" },
        hasNativeFloor: true,
        segmenter: new Intl.Segmenter("zh", { granularity: "word" }),
      });
    expect(await masked("Morgan Stanley")).toBe("Morgan Stanley");
    expect(await masked('{"by":"Julia Brandt"}')).toBe('{"by":"[PERSON]"}');
  });

  /** @scenario "The check in the process keeps what is not a name or must not be hidden" */
  it("keeps people under a custom rule with only places", async () => {
    const text = "my name is Julia Brandt and I live in Rotterdam";

    const cleared = await masked(text, { entities: ["LOCATION"] });

    expect(cleared).toBe("my name is Julia Brandt and I live in [LOCATION]");
  });
});
