/** Spec: modules/data-privacy/specs/pii-local-names.feature */
import { describe, expect, it } from "vitest";

import { localNamesIn } from "../pii-local-names.rules.ts";

const segmenter = new Intl.Segmenter("zh", { granularity: "word" });

/** The text with each finding replaced by its marker. */
function hidden(text: string): string {
  let out = "";
  let at = 0;
  for (const { entity, start, end } of localNamesIn({ text, segmenter })) {
    out += `${text.slice(at, start)}[${entity}]`;
    at = end;
  }
  return out + text.slice(at);
}

describe("given a text checked for names and places in this process", () => {
  /** @scenario "Names and places in a sentence are hidden" */
  it.each([
    [
      "Hi, my name is Julia Brandt and I live in Rotterdam.",
      "Hi, my name is [PERSON] and I live in [LOCATION].",
    ],
    ["Ich heiße Jonas Weber und wohne in Hamburg.", "Ich heiße [PERSON] und wohne in [LOCATION]."],
    [
      "Bonjour, je m'appelle Camille Laurent, j'habite à Lyon.",
      "Bonjour, je m'appelle [PERSON], j'habite à [LOCATION].",
    ],
    ["Меня зовут Ирина Соколова, я живу в Казани.", "Меня зовут [PERSON], я живу в [LOCATION]."],
    ["मेरा नाम अमित शर्मा है और मैं दिल्ली में रहता हूँ।", "मेरा नाम [PERSON] है और मैं [LOCATION] में रहता हूँ।"],
  ])("hides the name and the place in %s", (text, expected) => {
    expect(hidden(text)).toBe(expected);
  });

  /** @scenario "A name in small letters is found after words that announce it" */
  it("finds a name in small letters whose words are rarely anything else", () => {
    expect(hidden("my name is priya nair, can you change my delivery address?")).toBe(
      "my name is [PERSON], can you change my delivery address?",
    );
  });

  /** @scenario "Ordinary words with a capital stay readable" */
  it.each([
    "What is the refund policy for orders placed on Monday?",
    "You are a helpful assistant. Answer in English. Use Python and React when needed.",
    "Summarise the API response and return JSON with the fields UserName and OrderId.",
    "Error: TypeError at UserService.getName (src/services/User.ts:42) Cannot read properties",
    "# System Prompt\n## Tone and Style\nBe concise. Never Reveal Internal Notes.",
  ])("finds nothing in %s", (text) => {
    expect(hidden(text)).toBe(text);
  });

  /** @scenario "The values of a JSON object are checked and its keys are kept" */
  it("finds the name and the city of a JSON object and no key", () => {
    const text = '{"UserName": "Julia Brandt", "City": "Rotterdam", "Status": "Active"}';

    expect(hidden(text)).toBe('{"UserName": "[PERSON]", "City": "[LOCATION]", "Status": "Active"}');
  });

  /** @scenario "A Chinese name is found after words that announce it or before a title" */
  it("finds a Chinese name by the words around it", () => {
    expect(hidden("我叫王小明，我想退货。")).toBe("我叫[PERSON]，我想退货。");
    expect(hidden("李伟先生明天来。")).toBe("[PERSON]先生明天来。");
  });

  /** @scenario "Names in Japanese, Korean and Thai are not looked for" */
  it.each(["私の名前は田中太郎です。", "제 이름은 김민수입니다.", "ผมชื่อสมชาย ใจดี"])(
    "finds nothing in %s",
    (text) => {
      expect(localNamesIn({ text, segmenter })).toEqual([]);
    },
  );

  /** @scenario "Every finding covers the text it was read from" */
  it("finds the same name at each of its places in a long text", () => {
    const text = "Julia Brandt from Rotterdam called about her order.\n".repeat(500);

    const found = localNamesIn({ text, segmenter });

    expect(found).toHaveLength(1_000);
    expect(found.every(({ start }, i) => start >= (found[i - 1]?.end ?? 0))).toBe(true);
    expect(new Set(found.map(({ start, end }) => text.slice(start, end)))).toEqual(
      new Set(["Julia Brandt", "Rotterdam"]),
    );
  });
});
