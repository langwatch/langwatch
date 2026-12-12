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

  describe("when JSON nests deeper than the walker follows", () => {
    it("finds the object inside it instead of throwing", () => {
      const value = `${"[".repeat(200)}{"user_name": "Maria"}${"]".repeat(200)}`;
      expect(scopedTextOf({ key: "input.value", value, scope: fields }).pieces).toEqual(["Maria"]);
    });
  });
});
