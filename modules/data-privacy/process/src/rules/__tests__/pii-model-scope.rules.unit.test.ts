/** Spec: modules/data-privacy/specs/pii-model-field-scope.feature */
import { PLATFORM_DEFAULT_DATA_PRIVACY } from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import { type PiiModelScope, piiModelScopeOf, scopedTextOf } from "../pii-model-scope.rules.ts";

function scopeOf({
  fields,
  skipCategories,
}: {
  fields?: string[];
  skipCategories?: ("input" | "output" | "system" | "tools")[];
}): PiiModelScope {
  return piiModelScopeOf({
    ...PLATFORM_DEFAULT_DATA_PRIVACY.pii,
    level: "strict",
    ...(fields ? { fields } : {}),
    ...(skipCategories ? { skipCategories } : {}),
  });
}

/** The value rebuilt with every piece replaced by `[REDACTED <piece>]`. */
function redactAll(scoped: ReturnType<typeof scopedTextOf>): string {
  return scoped.rebuild(scoped.pieces.map((piece) => `[REDACTED ${piece}]`));
}

const TRANSACTION = {
  description: "Card payment AH Amsterdam",
  counterparty: "Jan de Vries",
  amount: 12.5,
  user_name: "Maria Jansen",
  date: "2026-12-01",
  code: "X12",
};

describe("piiModelScopeOf()", () => {
  describe("when the policy names no fields and skips no category", () => {
    /** @scenario "A Strict rule with no fields sends every text as before" */
    it("sends a value whole", () => {
      const scope = scopeOf({});
      const scoped = scopedTextOf({ key: "gen_ai.prompt", value: "Hi Maria", scope });
      expect(scoped.pieces).toEqual(["Hi Maria"]);
      expect(scoped.whole).toBe(true);
      expect(scoped.rebuild(["Hi [PERSON]"])).toBe("Hi [PERSON]");
    });
  });
});

describe("scopedTextOf()", () => {
  const fields = scopeOf({ fields: ["counterparty", "user_name"] });

  describe("when the value is a JSON object holding listed and other keys", () => {
    /** @scenario "Only the values of the listed fields reach the model" */
    it("sends only the listed values", () => {
      const scoped = scopedTextOf({
        key: "input.value",
        value: JSON.stringify(TRANSACTION),
        scope: fields,
      });
      expect(scoped.pieces).toEqual(["Jan de Vries", "Maria Jansen"]);
      expect(scoped.whole).toBe(false);
    });

    /** @scenario "Redacted values are written back in place" */
    it("replaces each value inside its string and keeps every other byte", () => {
      const value = `{ "counterparty":  "Jan de Vries",\n  "amount": 12.5, "user_name": "Maria Jansen" }`;
      const scoped = scopedTextOf({ key: "input.value", value, scope: fields });

      const stored = scoped.rebuild(["[PERSON]", '[PERSON] "quoted"']);

      expect(stored).toBe(
        `{ "counterparty":  "[PERSON]",\n  "amount": 12.5, "user_name": "[PERSON] \\"quoted\\"" }`,
      );
      expect(JSON.parse(stored)).toMatchObject({ user_name: '[PERSON] "quoted"' });
    });

    it("keeps the original bytes of a value the model left unchanged", () => {
      const value = `{"user_name": "Mar\\u00eda"}`;
      const scoped = scopedTextOf({ key: "input.value", value, scope: fields });

      expect(scoped.pieces).toEqual(["María"]);
      expect(scoped.rebuild(["María"])).toBe(value);
    });
  });

  describe("when the listed key sits in JSON held in a chat message's content string", () => {
    /** @scenario "A listed field inside JSON held in a message content string reaches the model" */
    it("sends the nested value and stores valid JSON at both levels", () => {
      const value = JSON.stringify([
        { role: "system", content: "You classify bank transactions." },
        { role: "user", content: JSON.stringify(TRANSACTION) },
        { role: "assistant", content: "groceries" },
      ]);
      const scoped = scopedTextOf({ key: "gen_ai.input.messages", value, scope: fields });

      expect(scoped.pieces).toEqual(["Jan de Vries", "Maria Jansen"]);
      const stored = scoped.rebuild(["[PERSON]", "[PERSON]"]);
      const messages = JSON.parse(stored) as { content: string }[];
      expect(JSON.parse(messages[1]!.content)).toEqual({
        ...TRANSACTION,
        counterparty: "[PERSON]",
        user_name: "[PERSON]",
      });
      expect(messages[0]!.content).toBe("You classify bank transactions.");
    });
  });

  describe("when the JSON object sits between sentences of prose", () => {
    /** @scenario "A listed field inside JSON written into prose reaches the model" */
    it("sends the value and keeps the prose as it was", () => {
      const value = `Classify this {not json} transaction: {"user_name": "Maria Jansen"} thanks!`;
      const scoped = scopedTextOf({ key: "gen_ai.prompt", value, scope: fields });

      expect(scoped.pieces).toEqual(["Maria Jansen"]);
      expect(redactAll(scoped)).toBe(
        `Classify this {not json} transaction: {"user_name": "[REDACTED Maria Jansen]"} thanks!`,
      );
    });
  });

  describe("when the value names a listed key but is broken JSON", () => {
    /** @scenario "A value that is not valid JSON gets only the floor" */
    it("sends nothing and keeps the value", () => {
      const value = `{"user_name": "Maria Jansen", "amount": }`;
      const scoped = scopedTextOf({ key: "input.value", value, scope: fields });

      expect(scoped.pieces).toEqual([]);
      expect(scoped.rebuild([])).toBe(value);
    });
  });

  describe("when a listed key holds a number, boolean or null", () => {
    /** @scenario "A listed key holding a number, boolean or null sends nothing" */
    it("sends nothing", () => {
      const scope = scopeOf({ fields: ["amount", "paid", "note"] });
      const scoped = scopedTextOf({
        key: "input.value",
        value: `{"amount": 12.5, "paid": true, "note": null}`,
        scope,
      });
      expect(scoped.pieces).toEqual([]);
    });
  });

  describe("when a listed key holds an object or array", () => {
    /** @scenario "A listed key holding an object or array sends every string beneath it" */
    it("sends every string beneath it", () => {
      const value = JSON.stringify({
        counterparty: { name: "Jan de Vries", iban: "NL91ABNA0417164300", aliases: ["Jan"] },
        other: "kept",
      });
      const scoped = scopedTextOf({ key: "input.value", value, scope: fields });
      expect(scoped.pieces).toEqual(["Jan de Vries", "NL91ABNA0417164300", "Jan"]);
    });
  });

  describe("when the attribute is named for a listed field", () => {
    /** @scenario "An attribute named for a listed field is sent whole" */
    it("sends the whole value", () => {
      const scoped = scopedTextOf({
        key: "metadata.user_name",
        value: "Maria Jansen",
        scope: fields,
      });
      expect(scoped.pieces).toEqual(["Maria Jansen"]);
      expect(scoped.whole).toBe(true);
    });

    /** @scenario "An attribute named for a listed field is labelled with that field" */
    it("labels the whole value with that field", () => {
      const scoped = scopedTextOf({
        key: "metadata.user_name",
        value: "Maria Jansen",
        scope: fields,
      });
      expect(scoped.fields).toEqual(["user_name"]);
    });
  });

  describe("when the same value sits under objects of two listed keys", () => {
    /** @scenario "A value nested under a listed key is labelled by that key" */
    it("labels each by its listed key and the key below it", () => {
      const scope = scopeOf({ fields: ["first_name", "country"] });
      const value = JSON.stringify({
        first_name: { value: "Jordan" },
        country: { value: "Jordan", aliases: ["JO"] },
      });
      const scoped = scopedTextOf({ key: "input.value", value, scope });
      expect(scoped.pieces).toEqual(["Jordan", "Jordan", "JO"]);
      expect(scoped.fields).toEqual(["first_name.value", "country.value", "country.aliases"]);
    });
  });

  describe("when the value holds none of the listed keys", () => {
    it("sends nothing from plain text or JSON", () => {
      expect(
        scopedTextOf({ key: "gen_ai.prompt", value: "Hi Maria", scope: fields }).pieces,
      ).toEqual([]);
      expect(
        scopedTextOf({ key: "input.value", value: `{"name": "Maria"}`, scope: fields }).pieces,
      ).toEqual([]);
    });
  });

  describe("when the system category is skipped", () => {
    const skip = scopeOf({ skipCategories: ["system"] });

    it("sends nothing from the system instructions attribute", () => {
      expect(
        scopedTextOf({ key: "gen_ai.system_instructions", value: "You are Bob", scope: skip })
          .pieces,
      ).toEqual([]);
    });

    it("sends every string of a chat array except the system message", () => {
      const value = JSON.stringify([
        { role: "system", content: "You are Bob" },
        { role: "user", content: "I am Maria" },
      ]);
      const scoped = scopedTextOf({ key: "gen_ai.input.messages", value, scope: skip });

      expect(scoped.pieces).toEqual(["user", "I am Maria"]);
      expect(JSON.parse(redactAll(scoped))).toEqual([
        { role: "system", content: "You are Bob" },
        { role: "[REDACTED user]", content: "[REDACTED I am Maria]" },
      ]);
    });

    it("sends a value with no system message whole", () => {
      const value = JSON.stringify([{ role: "user", content: "I am Maria" }]);
      const scoped = scopedTextOf({ key: "gen_ai.input.messages", value, scope: skip });
      expect(scoped.pieces).toEqual([value]);
      expect(scoped.whole).toBe(true);
    });

    it("skips a system message holding a listed field when fields are listed too", () => {
      const scope = scopeOf({ fields: ["user_name"], skipCategories: ["system"] });
      const value = JSON.stringify([
        { role: "system", content: `{"user_name": "Example"}` },
        { role: "user", content: `{"user_name": "Maria"}` },
      ]);
      expect(scopedTextOf({ key: "gen_ai.input.messages", value, scope }).pieces).toEqual([
        "Maria",
      ]);
    });
  });

  describe("when the field walk cannot finish a value", () => {
    /** @scenario "A value the field walk cannot finish is sent whole" */
    it("sends valid JSON nested deeper than the walker follows whole", () => {
      const deep = `${"[".repeat(80)}1${"]".repeat(80)}`;
      const value = `{"user_name": "Maria", "x": ${deep}}`;
      const scoped = scopedTextOf({ key: "input.value", value, scope: fields });

      expect(scoped.pieces).toEqual([value]);
      expect(scoped.rebuild(["[PERSON] stored"])).toBe("[PERSON] stored");
    });

    /** @scenario "A value the field walk cannot finish is sent whole" */
    it("sends prose with more broken objects than the walker tries whole", () => {
      const value = `${"{ ".repeat(300)} {"user_name": "Maria"}`;
      const scoped = scopedTextOf({ key: null, value, scope: fields });
      expect(scoped.pieces).toEqual([value]);
    });

    it("sends nothing from it when a category is skipped", () => {
      const scope = scopeOf({ fields: ["user_name"], skipCategories: ["system"] });
      const value = `{"user_name": "Maria", "x": ${"[".repeat(80)}1${"]".repeat(80)}}`;
      expect(scopedTextOf({ key: "input.value", value, scope }).pieces).toEqual([]);
    });
  });

  describe("when broken JSON inside a large value would make the walk read it many times", () => {
    /** @scenario "Scanning a large broken value stays linear in its length" */
    it("stops after a bounded amount of reading and sends the value whole", () => {
      const value = `log ${'{"user_name": '.repeat(60)}"${"x".repeat(1_000_000)}`;

      const started = performance.now();
      const scoped = scopedTextOf({ key: null, value, scope: fields });
      const elapsed = performance.now() - started;

      expect(scoped.pieces).toEqual([value]);
      expect(elapsed).toBeLessThan(1_000);
    });

    /** @scenario "Scanning a large broken value stays linear in its length" */
    it("sends nothing from it when a category is skipped", () => {
      const scope = scopeOf({ fields: ["user_name"], skipCategories: ["system"] });
      const value = `log ${'{"user_name": '.repeat(60)}"${"x".repeat(1_000_000)}`;
      expect(scopedTextOf({ key: null, value, scope }).pieces).toEqual([]);
    });
  });

  describe("when the value is one JSON-encoded string holding a listed key", () => {
    /** @scenario "A listed field inside a JSON-encoded string value reaches the model" */
    it("sends the value and stores the string with it redacted", () => {
      const value = JSON.stringify(JSON.stringify({ user_name: "Ann Lee", code: "X12" }));
      const scoped = scopedTextOf({ key: "input.value", value, scope: fields });

      expect(scoped.pieces).toEqual(["Ann Lee"]);
      const stored = JSON.parse(JSON.parse(redactAll(scoped)) as string) as unknown;
      expect(stored).toEqual({ user_name: "[REDACTED Ann Lee]", code: "X12" });
    });
  });

  describe("when a listed key is spelled with JSON escapes", () => {
    /** @scenario "A listed key spelled with JSON escapes reaches the model" */
    it("matches the key by its decoded name", () => {
      const value = `{"user\\u005fname": "Maria Jansen", "code": "X12"}`;
      const scoped = scopedTextOf({ key: "input.value", value, scope: fields });

      expect(scoped.pieces).toEqual(["Maria Jansen"]);
      expect(redactAll(scoped)).toBe(
        `{"user\\u005fname": "[REDACTED Maria Jansen]", "code": "X12"}`,
      );
    });
  });

  describe("when broken JSON holds a complete object with a listed key", () => {
    /** @scenario "A complete JSON object inside broken JSON is still read" */
    it("sends the value of the complete object and keeps the rest", () => {
      const value = `{"meta": {"user_name": "Maria Jansen"}, "amount": }`;
      const scoped = scopedTextOf({ key: "input.value", value, scope: fields });

      expect(scoped.pieces).toEqual(["Maria Jansen"]);
      expect(redactAll(scoped)).toBe(
        `{"meta": {"user_name": "[REDACTED Maria Jansen]"}, "amount": }`,
      );
    });
  });

  describe("when an attribute named for a listed field holds a skipped message", () => {
    /** @scenario "An attribute named for a listed field still leaves out a skipped message" */
    it("sends every string of the attribute except the skipped message", () => {
      const scope = scopeOf({ fields: ["messages"], skipCategories: ["system"] });
      const value = JSON.stringify([
        { role: "system", content: "You are Bob" },
        { role: "user", content: "I am Maria" },
      ]);
      const scoped = scopedTextOf({ key: "gen_ai.input.messages", value, scope });

      expect(scoped.pieces).toEqual(["user", "I am Maria"]);
      expect(scoped.whole).toBe(false);
    });

    it("sends the attribute whole when it holds no skipped message", () => {
      const scope = scopeOf({ fields: ["messages"], skipCategories: ["system"] });
      const value = JSON.stringify([{ role: "user", content: "I am Maria" }]);
      const scoped = scopedTextOf({ key: "gen_ai.input.messages", value, scope });

      expect(scoped.pieces).toEqual([value]);
      expect(scoped.whole).toBe(true);
    });
  });

  describe("when a skipped message sits inside prose or inside a JSON string", () => {
    const skip = scopeOf({ skipCategories: ["system"] });

    /** @scenario "A skipped message inside prose or a JSON string never reaches the model" */
    it("sends the prose around a chat object but not its system message", () => {
      const value = `Request for Maria: {"role": "system", "content": "You are Bob"} done.`;
      const scoped = scopedTextOf({ key: null, value, scope: skip });

      expect(scoped.pieces).toEqual(["Request for Maria: ", " done."]);
      expect(scoped.rebuild(["Request for [PERSON]: ", " done."])).toBe(
        `Request for [PERSON]: {"role": "system", "content": "You are Bob"} done.`,
      );
    });

    /** @scenario "A skipped message inside prose or a JSON string never reaches the model" */
    it("leaves out a system message held in a JSON string", () => {
      const inner = JSON.stringify([
        { role: "system", content: "You are Bob" },
        { role: "user", content: "I am Maria" },
      ]);
      const value = JSON.stringify({ request: inner });
      const scoped = scopedTextOf({ key: "input.value", value, scope: skip });

      expect(scoped.pieces).toEqual(["user", "I am Maria"]);
      const stored = JSON.parse(redactAll(scoped)) as { request: string };
      expect(JSON.parse(stored.request)).toEqual([
        { role: "system", content: "You are Bob" },
        { role: "[REDACTED user]", content: "[REDACTED I am Maria]" },
      ]);
    });

    it("sends prose with no skipped message whole", () => {
      const value = `Request for Maria: {"role": "user", "content": "hi"} done.`;
      const scoped = scopedTextOf({ key: null, value, scope: skip });
      expect(scoped.pieces).toEqual([value]);
      expect(scoped.whole).toBe(true);
    });
  });

  describe("when a skipped category is set and structured text is too deep to walk", () => {
    /** @scenario "Structured text too deep to walk under a skipped category gets only the floor" */
    it("sends nothing from the value", () => {
      const skip = scopeOf({ skipCategories: ["system"] });
      const value = JSON.stringify({
        messages: [{ role: "system", content: "You are Bob" }],
        deep: JSON.parse(`${"[".repeat(80)}"Maria"${"]".repeat(80)}`) as unknown,
      });
      expect(scopedTextOf({ key: "input.value", value, scope: skip }).pieces).toEqual([]);
    });
  });

  describe("when an object holds a business role rather than a chat message", () => {
    /** @scenario "An object with a business role is not a chat message" */
    it("sends its listed strings", () => {
      const scope = scopeOf({ fields: ["user_name"], skipCategories: ["system"] });
      const value = JSON.stringify({ role: "system", user_name: "Maria Jansen", amount: 3 });
      expect(scopedTextOf({ key: "input.value", value, scope }).pieces).toEqual(["Maria Jansen"]);
    });

    /** @scenario "An object with a business role is not a chat message" */
    it("reads neither a plain id, a role list nor a non-LangChain class path as a role", () => {
      const scope = scopeOf({ fields: ["user_name"], skipCategories: ["system"] });
      const records = [
        { id: "system", kwargs: { user_name: "Maria Jansen" } },
        { id: ["acme", "system"], kwargs: { user_name: "Maria Jansen" } },
        { role: ["admin", "developer"], content: "note", user_name: "Maria Jansen" },
      ];
      for (const record of records) {
        const value = JSON.stringify(record);
        expect(scopedTextOf({ key: "input.value", value, scope }).pieces).toEqual(["Maria Jansen"]);
      }
    });
  });

  describe("when the system category is skipped and a value takes another message shape", () => {
    const skip = scopeOf({ skipCategories: ["system"] });

    /** @scenario "A system message in another message shape never reaches the model" */
    it("leaves out a LangChain system message", () => {
      const value = JSON.stringify([
        { type: "system", data: { content: "You are Bob" } },
        { type: "human", data: { content: "I am Maria" } },
      ]);
      const scoped = scopedTextOf({ key: "input.value", value, scope: skip });
      expect(scoped.pieces).toEqual(["human", "I am Maria"]);
    });

    /** @scenario "A system message in another message shape never reaches the model" */
    it("leaves out LangChain system chunks and dumpd system messages", () => {
      const value = JSON.stringify([
        { type: "SystemMessageChunk", content: "You are Bob", additional_kwargs: {} },
        {
          lc: 1,
          type: "constructor",
          id: ["langchain", "schema", "messages", "SystemMessage"],
          kwargs: { content: "You are Ann" },
        },
        { type: "HumanMessageChunk", content: "I am Maria", additional_kwargs: {} },
      ]);
      const scoped = scopedTextOf({ key: null, value, scope: skip });

      expect(scoped.pieces).toEqual(["HumanMessageChunk", "I am Maria"]);
    });

    /** @scenario "A system message in another message shape never reaches the model" */
    it("leaves out a message whose duplicate role keys name a skipped role", () => {
      const value = `[{"role": "user", "role": "system", "content": "You are Bob"}, {"role": "user", "content": "I am Maria"}]`;
      const scoped = scopedTextOf({ key: "input.value", value, scope: skip });
      expect(scoped.pieces).toEqual(["user", "I am Maria"]);
    });

    /** @scenario "A system message in another message shape never reaches the model" */
    it("leaves out a system message in a value that is one JSON-encoded string", () => {
      const value = JSON.stringify(
        JSON.stringify([
          { role: "system", content: "You are Bob" },
          { role: "user", content: "I am Maria" },
        ]),
      );
      const scoped = scopedTextOf({ key: null, value, scope: skip });

      expect(scoped.pieces).toEqual(["user", "I am Maria"]);
      const stored = JSON.parse(JSON.parse(redactAll(scoped)) as string) as unknown;
      expect(stored).toEqual([
        { role: "system", content: "You are Bob" },
        { role: "[REDACTED user]", content: "[REDACTED I am Maria]" },
      ]);
    });

    it("sends a JSON-encoded string with no system message whole", () => {
      const value = JSON.stringify(JSON.stringify([{ role: "user", content: "I am Maria" }]));
      const scoped = scopedTextOf({ key: null, value, scope: skip });
      expect(scoped.pieces).toEqual([value]);
      expect(scoped.whole).toBe(true);
    });
  });

  describe("when prose comes before an object holding a skipped message", () => {
    /** @scenario "Prose before a skipped message is read first" */
    it("puts the prose piece before the object's pieces", () => {
      const skip = scopeOf({ skipCategories: ["system"] });
      const value = `Hi Maria ${JSON.stringify({
        messages: [
          { role: "user", content: "I am Jan" },
          { role: "system", content: "You are Bob" },
        ],
      })} end`;
      const scoped = scopedTextOf({ key: null, value, scope: skip });

      expect(scoped.pieces).toEqual(["Hi Maria ", "user", "I am Jan", " end"]);
      expect(redactAll(scoped)).toContain("[REDACTED Hi Maria ]{");
    });
  });

  describe("when fields are listed, a category is skipped and an object in prose is too deep", () => {
    /** @scenario "Structured text too deep to walk under a skipped category gets only the floor" */
    it("sends nothing from inside that object", () => {
      const scope = scopeOf({ fields: ["user_name"], skipCategories: ["system"] });
      const deep = `${"[".repeat(80)}1${"]".repeat(80)}`;
      const value = `Log: {"role": "system", "content": {"user_name": "Maria"}, "x": ${deep}}`;
      expect(scopedTextOf({ key: null, value, scope }).pieces).toEqual([]);
    });
  });

  describe("when a long run of messages comes before a skipped message", () => {
    /** @scenario "A skipped message inside prose or a JSON string never reaches the model" */
    it("reads every valid object, so the late system message is still left out", () => {
      const skip = scopeOf({ skipCategories: ["system"] });
      const lines = Array.from({ length: 300 }, (_, index) =>
        JSON.stringify({ role: "user", content: `message ${index}` }),
      );
      lines.push(JSON.stringify({ role: "system", content: "You are Bob" }));
      const scoped = scopedTextOf({ key: null, value: lines.join("\n"), scope: skip });

      expect(scoped.whole).toBe(false);
      expect(scoped.pieces.some((piece) => piece.includes("message 299"))).toBe(true);
      expect(scoped.pieces.some((piece) => piece.includes("You are Bob"))).toBe(false);
    });
  });
});
