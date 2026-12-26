/**
 * Reading JSON may only add masks: what a scan of the text as sent masks stays masked. That scan
 * is the same engine over the text with `"` as `'`, which the rules treat alike and which leaves
 * nothing to decode. Spec: specs/data-privacy/redaction-json-escapes.feature
 */
import { describe, expect, it } from "vitest";

import { redactStringNative } from "../contentRedaction.ts";
import { findEssentialPii, redactEssentialPiiInText } from "../essentialPii.ts";
import { detectSecretsInText, redactSecretsInText } from "../secrets.ts";
import { redactReportText } from "../sessionReport.ts";

const LETTERS = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const DIGITS = "0123456789";

/** A generator of the same texts on every run. */
function generator(seed: number) {
  let state = seed;
  const below = (limit: number): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * limit);
  };
  const pick = <T>(from: ArrayLike<T>): T => from[below(from.length)]!;
  const chars = (length: number, from: string) => Array.from({ length }, () => pick(from)).join("");

  /** The words before a value, and the value that must go. */
  const sensitive = (): [string, string] =>
    pick([
      () => ["", `npm_${chars(36, LETTERS)}`],
      () => ["", `ghp_${chars(36, LETTERS)}`],
      () => ["", `sk-proj-${chars(40, LETTERS)}`],
      () => ["Bearer ", chars(32, LETTERS)],
      () => [
        pick(["password: ", "postgres_password: ", "client_secret=", "API_KEY: "]),
        chars(32, LETTERS),
      ],
      () => ["postgres://app:", chars(12, LETTERS)],
      () => ["", `ada.${chars(5, "abcdefgh")}@example.com`],
      () => ["", `+31 6 ${chars(8, DIGITS)}`],
      () => ["", `(415) 555-${chars(4, DIGITS)}`],
      () => [
        pick(["", "card ", "card_number=", "card_token: "]),
        pick(["4111111111111111", "5500005555555559", "4111 1111 1111 1111"]),
      ],
      () => ["", `8.8.${below(255)}.${below(255)}`],
      () => ["", pick(["DE89370400440532013000", "536-22-1234", "529.982.247-25"])],
    ] as (() => [string, string])[])();
  const between = (): string =>
    pick([
      () => `\n${1 + below(9)}${pick([" ", ". ", ") ", " - "])}`,
      () => pick(["\n", "\n  ", "\r\n", "\t", " ", "/", ", ", "<", ">", "(", "", "\n- "]),
      () =>
        pick(["C:\\", "\\", "\\n", '"', " 2026-12-23 14:05", "\n2026-12-23 ", chars(3, DIGITS)]),
    ])();
  const wrap = (content: string): string =>
    pick([
      () => content,
      () => JSON.stringify({ content }),
      () => JSON.stringify([{ arguments: JSON.stringify({ content }) }]),
      () => JSON.stringify({ content: `["${content}"]` }),
      () => JSON.stringify({ content: `"${content}"` }).replaceAll("/", "\\/"),
      () => JSON.stringify({ content }).slice(0, -3),
      () => `INFO sent ${JSON.stringify({ content })} in 3 ms`,
      () => `path = "${content}"`,
    ])();

  return (): { text: string; values: string[] } => {
    const values: string[] = [];
    let content = pick(["", "Cards on file:", "credentials:", "Token type: Bearer", "Call"]);
    for (let i = below(4); i >= 0; i--) {
      const [words, value] = sensitive();
      values.push(value);
      content += between() + words + value + between();
    }
    return { text: wrap(content), values };
  };
}

type Span = { start: number; end: number };

/** Whether `spans`, which are in order, cover all of the wanted one but an escape's own letter. */
function isCovered({ text, wanted, spans }: { text: string; wanted: Span; spans: Span[] }) {
  const isEscapeLetter = text[wanted.start - 1] === "\\" && /[bfnrtu]/.test(text[wanted.start]!);
  let from = wanted.start;
  const covering = spans.find(({ start, end }) => start <= wanted.start + 1 && end > wanted.start);
  if (isEscapeLetter && covering?.start === from + 1) from++;
  for (const { start, end } of spans) if (start <= from && end > from) from = end;
  return from >= wanted.end;
}

const occurrences = (text: string, part: string) => text.split(part).length - 1;

/** Every five characters in a row of a value, so one that is left in part counts as left. */
const partsOf = (value: string) =>
  Array.from({ length: Math.max(1, value.length - 4) }, (_, i) => value.slice(i, i + 5));

const POLICY = {
  pii: { level: "essential", entities: [], exceptPatterns: [] },
  secrets: { enabled: true, customPatterns: [] },
} as const;

const PASSES: [string, (text: string) => string][] = [
  ["a trace at ingest", (text) => redactStringNative({ text, policy: POLICY }).text],
  ["credentials", (text) => redactSecretsInText({ text }).text],
  [
    "custom patterns",
    (text) => redactSecretsInText({ text, customPatterns: [/\b\w{12}\b/g] }).text,
  ],
  ["personal data", (text) => redactEssentialPiiInText({ text }).text],
  ["the session report", (text) => redactReportText({ text }).text],
];
const SEARCHES: [string, (text: string) => Span[]][] = [
  ["credentials", (text) => detectSecretsInText({ text })],
  ["personal data", (text) => findEssentialPii({ text })],
];

describe("redaction of generated texts", () => {
  const next = generator(20_261_223);
  const samples = Array.from({ length: 1_500 }, next);
  const asSent = (text: string) => text.replaceAll('"', "'");

  /** @scenario "Whatever a scan of the text as sent masks stays masked" */
  it.each(PASSES)("leaves no value that a scan as sent masks: %s", (_name, redact) => {
    const kept = samples.filter(({ text, values }) => {
      const [before, after] = [redact(asSent(text)), redact(text)];
      return values
        .flatMap(partsOf)
        .some((part) => occurrences(after, part) > occurrences(before, part));
    });

    expect(kept.map(({ text }) => text)).toEqual([]);
  });

  /** @scenario "Whatever a scan of the text as sent masks stays masked" */
  it.each(SEARCHES)("reports what a scan as sent reports: %s", (_name, find) => {
    const missed = samples.filter(({ text }) => {
      const spans = find(text);
      return find(asSent(text)).some((wanted) => !isCovered({ text, wanted, spans }));
    });

    expect(missed.map(({ text }) => text)).toEqual([]);
  });
});
