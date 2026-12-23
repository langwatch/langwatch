/** Spec: specs/data-privacy/redaction-readable-results.feature */
import { describe, expect, it } from "vitest";

import { redactStringNative } from "../contentRedaction.ts";
import { compilePiiExceptPatterns } from "../essentialPii.ts";
import { hasRedactionMarker } from "../markers.ts";

const GITHUB_KEY = `ghp_${"a1B2c3D4e5F6".repeat(3)}`;

function ingest(
  text: string,
  { patterns, exceptions = [] }: { patterns?: RegExp[]; exceptions?: string[] } = {},
): string {
  return redactStringNative({
    text,
    policy: {
      pii: { level: "essential", entities: [], exceptPatterns: exceptions },
      secrets: { enabled: true, customPatterns: [] },
    },
    compiledSecretPatterns: patterns,
    compiledPiiExceptions: compilePiiExceptPatterns(exceptions),
  }).text;
}

describe("given JSON whose member names are personal data", () => {
  /** @scenario "Members named by personal data keep names of their own" */
  it("numbers the names that would be the same", () => {
    const orders = { "ada@example.com": 1, "[EMAIL_ADDRESS_2]": 2, "bob@example.com": 3, x: 4 };
    const named = '{"[EMAIL_ADDRESS]":1,"[EMAIL_ADDRESS_2]":2,"[EMAIL_ADDRESS_3]":3,"x":4}';

    expect(ingest(JSON.stringify(orders))).toBe(named);
    expect(JSON.parse(ingest(JSON.stringify({ args: JSON.stringify(orders) }))).args).toBe(named);
    expect(hasRedactionMarker("[EMAIL_ADDRESS_3]")).toBe(true);
  });

  /** @scenario "Members named by personal data keep names of their own" */
  it("leaves the same name in two objects, and a value, without a number", () => {
    const sent = [{ "ada@example.com": "ada@example.com" }, { "bob@example.com": 1 }];

    expect(ingest(JSON.stringify(sent))).toBe(
      '[{"[EMAIL_ADDRESS]":"[EMAIL_ADDRESS]"},{"[EMAIL_ADDRESS]":1}]',
    );
  });
});

describe("given a custom pattern that matches a whole JSON array", () => {
  /** @scenario "A marker in place of a whole array keeps its brackets" */
  it.each([
    ["one number", '{"ids":[12345]}', '{"ids":["[SECRET]"]}'],
    ["two numbers", '{"ids":[12345,678]}', '{"ids":["[SECRET]","[SECRET]"]}'],
    ["plain text", "ids [12345] end", "ids [SECRET] end"],
  ])("writes the marker whole for %s", (_, sent, stored) => {
    expect(ingest(sent, { patterns: [/\[[\d,]+\]/g] })).toBe(stored);
  });
});

describe("given text that a colon joins to a credential", () => {
  /** @scenario "The second half of a login is redacted with the credential before it" */
  it.each([
    ["plain text", `use ${GITHUB_KEY}:Zk41vQm9xTr7 now`, "use [SECRET]:[SECRET] now"],
    [
      "JSON text",
      JSON.stringify({ c: `a\n${GITHUB_KEY}:Zk41vQm9xTr7\nb` }),
      String.raw`{"c":"a\n[SECRET]:[SECRET]\nb"}`,
    ],
  ])("redacts both in %s", (_, sent, stored) => {
    expect(ingest(sent)).toBe(stored);
  });

  /** @scenario "The second half of a login is redacted with the credential before it" */
  it("keeps a line number, a short word, text after a space, and what follows a short match", () => {
    for (const rest of [":443", ":1234567", ":main", ": rotate it", " rotate"]) {
      expect(ingest(`${GITHUB_KEY}${rest}`)).toBe(`[SECRET]${rest}`);
    }
    expect(ingest("ticket-7:description", { patterns: [/\bticket-\d\b/g] })).toBe(
      "[SECRET]:description",
    );
  });
});

describe("given a card number directly against a letter", () => {
  const CARDS = ["4111 1111 1111 1111", "4111-1111-1111-1111", "3782 822463 10005"];

  /** @scenario "A card number that touches a letter is redacted whole" */
  it.each(CARDS)("redacts %s whole", (card) => {
    for (const [before, after] of [
      ["é", ""],
      ["", "é"],
      ["card", ""],
      ["", "exp"],
      ["n", "é"],
    ]) {
      expect(ingest(`${before}${card}${after}`)).toBe(`${before}[CREDIT_CARD]${after}`);
      expect(JSON.parse(ingest(JSON.stringify([`a\n${before}${card}${after}`])))).toEqual([
        `a\n${before}[CREDIT_CARD]${after}`,
      ]);
    }
    expect(ingest(`${card}ada@example.com`)).toMatch(/^\[[A-Z_]+\]$/);
  });

  /** @scenario "A card number that touches a letter is redacted whole" */
  it("redacts an address that starts with an excepted card number", () => {
    const text = "x -4111-1111-1111-1111ada@example.com y";

    expect(ingest(text, { exceptions: ["4111-.*"] })).toBe("x [EMAIL_ADDRESS] y");
  });

  /** @scenario "A card number that touches a letter is redacted whole" */
  it.each(["ab4111111111111111cd", "abcd4111-1111-1111-1111-1111abcdef12"])(
    "leaves the digits of the id %s",
    (id) => {
      expect(ingest(`span ${id} done`)).toBe(`span ${id} done`);
    },
  );
});

describe("given an excepted IBAN whose digits hold a card number", () => {
  const text = (iban: string) => JSON.stringify({ c: `a\n${iban}\nb` });

  /** @scenario "Digits are left to an IBAN only when its country has such IBANs" */
  it("keeps the IBAN of a country that has them, at its length", () => {
    const iban = "DE24 4111 1111 1111 1111 17";

    expect(ingest(text(iban), { exceptions: ["DE.*"] })).toBe(text(iban));
  });

  /** @scenario "Digits are left to an IBAN only when its country has such IBANs" */
  it.each([
    ["no country", "ZZ54 4111 1111 1111 1111 17", "ZZ54 [CREDIT_CARD] 17"],
    ["another length", "DE88 4111 1111 1111 1111", "DE88 [CREDIT_CARD]"],
  ])("redacts the card when the IBAN has %s", (_, iban, stored) => {
    expect(ingest(text(iban), { exceptions: ["DE.*", "ZZ.*"] })).toBe(text(stored));
  });
});
