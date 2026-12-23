/** Spec: specs/data-privacy/redaction-numbered-lists.feature */
import { describe, expect, it } from "vitest";

import { redactStringNative } from "../contentRedaction.ts";
import { redactReportText } from "../sessionReport.ts";

const POLICY = {
  pii: { level: "essential", entities: [], exceptPatterns: [] },
  secrets: { enabled: true, customPatterns: [] },
} as const;
const ingest = (text: string) => redactStringNative({ text, policy: POLICY }).text;
const report = (text: string) => redactReportText({ text }).text;

const LIST_NUMBERS = ["1 ", "12 ", "1. ", "1) ", "(1) ", "#1 ", "1 - ", "1: ", "  1 "];
const CARDS = ["4111111111111111", "4111 1111 1111 1111", "4111-1111-1111-1111", "378282246310005"];
const PHONES = ["+31 6 12345678", "(415) 555-2671"];

describe("given a numbered list", () => {
  /** @scenario "A value after a list number is redacted" */
  it.each(LIST_NUMBERS)("redacts what follows %j and keeps the number", (number) => {
    const list = (item: string) => `The list:\n${number}${item}\nand ${number}more`;
    const wanted: [(text: string) => string, string[]][] = [
      [ingest, [...CARDS, "2341 2341 2346"]],
      [report, CARDS],
      [ingest, [...PHONES, "020 123 4567", "06 12345678"]],
      [report, PHONES],
    ];

    for (const [redact, values] of wanted) {
      for (const value of values) {
        // A phone number may take a list number with it: 1 is also a country code.
        const kept = PHONES.includes(value) ? "" : number.replaceAll(/[()]/g, "\\$&");
        const pattern = new RegExp(`^The list:\\n.*${kept}\\[[A-Z_]+\\]\\nand `);
        const redacted = redact(list(value));
        const inJson = JSON.parse(redact(JSON.stringify({ c: list(value) }))).c;

        for (const text of [redacted, inJson]) {
          expect(text).toMatch(pattern);
          expect(text.endsWith(`and ${number}more`)).toBe(true);
        }
      }
    }
  });

  /** @scenario "Numbers that are not personal data stay in a list" */
  it.each([
    "1 1753371234567 started\n2 1753371234999 done",
    "1 4111111111111112 trace\n2 12345 items",
    "0.4111111111111111\n1 2026-12-23 14:05\n2 v1.2.3",
    "12 34 56\n1 000 000 users\n3 1-800 units",
  ])("leaves %j as it is", (text) => {
    expect(report(text)).toBe(text);
    expect(ingest(text)).toBe(text.replace("4111111111111111", "[CREDIT_CARD]"));
  });
});
