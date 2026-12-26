import { describe, expect, it, vi } from "vitest";

import {
  compilePolicyPiiExceptions,
  redactStringInTurns,
  redactStringNative,
  type RedactionPolicy,
} from "../contentRedaction.ts";
import { redactEssentialPiiInText } from "../essentialPii.ts";

/** Spec: specs/data-privacy/pii-redaction.feature. Texts over 250,000 characters. */

const LONG = 300_000;
/** Where the first slice ends. */
const CUT = 65_536;
const FILLER = "the agent read the order and wrote a summary. ";

const fillerOf = (length: number) =>
  FILLER.repeat(Math.ceil(length / FILLER.length)).slice(0, length);

function policyOf(pii: Partial<RedactionPolicy["pii"]> = {}): RedactionPolicy {
  return {
    pii: { level: "essential", entities: [], exceptPatterns: [], ...pii },
    secrets: { enabled: true, customPatterns: [] },
  };
}

/** `value` in a long text, `before` of its characters ahead of the first cut. */
function acrossCut({ value, before }: { value: string; before: number }): string {
  const lead = `${fillerOf(CUT - before - 1)} `;
  return `${lead}${value} ${fillerOf(LONG)}`;
}

/** What `value` becomes in a short text, and in a long one over the first cut. */
function redactShortAndLong({ value, before }: { value: string; before: number }) {
  const short = redactEssentialPiiInText({ text: `${FILLER}${value} ${FILLER}` });
  const long = redactEssentialPiiInText({ text: acrossCut({ value, before }) });
  const afterLength = ` ${fillerOf(LONG)}`.length;
  return {
    short: { ...short, text: short.text.slice(FILLER.length, -FILLER.length - 1) },
    long: { ...long, text: long.text.slice(CUT - before, -afterLength) },
  };
}

/** A generator of numbers in [0, below), the same ones for the same seed. */
function randomOf(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

const VALUES = [
  "ana@example.com",
  "+31 6 1234 5678",
  "(415) 555-0132",
  "06 1234 5678",
  "4111 1111 1111 1111",
  "DE89 3704 0044 0532 0130 00",
  "10.0.0.12",
  "078-05-1120",
  "111.444.777-35",
];
const JOINTS = ["", " ", "-", "/", ".", ", ", " (", ")", "+", "\t"];

/** Whole values, broken ones and digits next to each other, so that one hides or cuts another. */
function randomPiece(random: (below: number) => number): string {
  const digits = () => Array.from({ length: 1 + random(12) }, () => random(10)).join("");
  const parts = Array.from({ length: 1 + random(4) }, () => {
    const value = VALUES[random(VALUES.length)]!;
    const kind = random(3);
    if (kind === 0) return digits();
    return kind === 1 ? value : value.slice(random(value.length));
  });
  return parts.map((part) => part + JOINTS[random(JOINTS.length)]!).join("");
}

/** How a list of lines is sent: what stands before it, between its lines and after it. */
const FORMATS = {
  plain: { open: "", lineBreak: "\n", close: "", write: (piece: string) => piece },
  json: {
    open: '["',
    lineBreak: "\\n",
    close: '"]',
    write: (piece: string) => JSON.stringify(piece).slice(1, -1),
  },
};

describe("given a text over 250,000 characters", () => {
  const values = "ana@example.com card 4111 1111 1111 1111 tel +31 6 1234 5678";
  const markers = "[EMAIL_ADDRESS] card [CREDIT_CARD] tel [PHONE_NUMBER]";
  const holding = (each: string) =>
    [each, fillerOf(LONG / 2), each, fillerOf(LONG / 2), each].join("\n");

  /** @scenario "A long text is redacted as a short one is" */
  it("redacts it from start to end, plain and as JSON", () => {
    const plain = redactStringNative({ text: holding(values), policy: policyOf() });
    expect(plain).toEqual({ text: holding(markers), redactedCount: 9 });

    const json = (each: string) => JSON.stringify([{ role: "user", content: holding(each) }]);
    const asJson = redactStringNative({ text: json(values), policy: policyOf() });
    expect(asJson).toEqual({ text: json(markers), redactedCount: 9 });
  });

  /** @scenario "A long text is redacted as a short one is" */
  it("redacts only the chosen data types at the custom level", () => {
    const policy = policyOf({ level: "custom", entities: ["EMAIL_ADDRESS"] });
    const { text } = redactStringNative({ text: holding(values), policy });
    expect(text).toBe(holding(values.replace("ana@example.com", "[EMAIL_ADDRESS]")));
  });

  /** @scenario "A value on the cut between two slices of a long text is redacted whole" */
  it.each([
    ["an email address", "ana.maria@example.com", "[EMAIL_ADDRESS]"],
    ["a card number", "4111 1111 1111 1111", "[CREDIT_CARD]"],
    ["a phone number", "+31 6 1234 5678", "[PHONE_NUMBER]"],
    ["an IBAN", "DE89370400440532013000", "[IBAN_CODE]"],
  ])("redacts %s wherever the cut falls in it", (_name, value, marker) => {
    for (let before = 0; before <= value.length; before += 1) {
      const text = acrossCut({ value, before });
      const result = redactEssentialPiiInText({ text });
      const isWhole = result.text === text.replace(value, () => marker);
      expect({ before, isWhole, redactedCount: result.redactedCount }).toEqual({
        before,
        isWhole: true,
        redactedCount: 1,
      });
    }
  });

  /** @scenario "A value on the cut between two slices of a long text is redacted whole" */
  it.each([
    ["cards", "4111 1111 1111 1111 ", "[CREDIT_CARD] "],
    ["phone numbers", "(415) 555-0132 ", "[PHONE_NUMBER] "],
  ])("redacts every value of a list of %s that runs over every cut", (_name, value, marker) => {
    const count = Math.ceil(1_000_000 / value.length);
    expect(redactEssentialPiiInText({ text: value.repeat(count) })).toEqual({
      text: marker.repeat(count),
      redactedCount: count,
    });
  });

  /** @scenario "A value on the cut between two slices of a long text is redacted whole" */
  it.each([
    ["just over what is read around a cut", 20_000],
    ["over several slices", 200_000],
  ])("redacts an address whole whose first part runs %s", (_name, length) => {
    const address = `${"a.b-".repeat(length / 4)}@example.com`;
    for (const before of [1, length / 2, length, address.length - 1]) {
      const text = acrossCut({ value: address, before: Math.min(before, CUT - 1) });
      const result = redactEssentialPiiInText({ text });
      const isWhole = result.text === text.replace(address, "[EMAIL_ADDRESS]");
      expect({ before, isWhole, redactedCount: result.redactedCount }).toEqual({
        before,
        isWhole: true,
        redactedCount: 1,
      });
    }
  });

  /** @scenario "A value on the cut between two slices of a long text is redacted whole" */
  it.each([
    ["digits that are no phone number", "54155555928", 1, "54155555928"],
    ["a phone number after two digits", "08 (415) 555-8033", 0, "08 [PHONE_NUMBER]"],
  ])("reads %s at the cut as in a short text", (_name, value, before, redacted) => {
    const { short, long } = redactShortAndLong({ value, before });
    expect(short.text).toBe(redacted);
    expect(long).toEqual(short);
  });

  /** @scenario "A value on the cut between two slices of a long text is redacted whole" */
  it("reads numbers joined by dashes over the cut as in a short text", () => {
    const { short, long } = redactShortAndLong({ value: "84155555197-076-78-9486", before: 8 });
    expect(long).toEqual(short);
  });

  /** @scenario "A value on the cut between two slices of a long text is redacted whole" */
  it("knows a card number inside an IBAN over the cut is no card", () => {
    const iban = "DE61 4111 1111 1111 1111 30";
    for (let before = 0; before <= iban.length; before += 1) {
      // An escape in the text has it read for values in groups too.
      const text = `["${fillerOf(CUT - before - 3)} ${iban} ${fillerOf(LONG)}\\n"]`;
      const result = redactEssentialPiiInText({ text, entities: ["CREDIT_CARD"] });
      const isSame = result.text === text;
      expect({ before, isSame, redactedCount: result.redactedCount }).toEqual({
        before,
        isSame: true,
        redactedCount: 0,
      });
    }
  });

  /** @scenario "A value on the cut between two slices of a long text is redacted whole" */
  it.each(["plain", "json"] as const)(
    "redacts generated values over every cut as in a short text, as %s",
    (format) => {
      const { open, lineBreak, close, write } = FORMATS[format];
      const random = randomOf(11_257);
      // Each line is as long as a slice, with its values over the cut in its middle.
      const lines = Array.from({ length: 120 }, () => {
        const piece = write(randomPiece(random));
        const before = random(piece.length + 1);
        const lead = `${fillerOf(CUT / 2 - lineBreak.length - before - 1)} `;
        const rest = CUT / 2 + before - piece.length - 1;
        return { piece, before, line: `${lead}${piece} ${fillerOf(rest)}` };
      });
      const first = fillerOf(CUT / 2 - open.length);
      const text = [open + first, ...lines.map(({ line }) => line)].join(lineBreak) + close;
      const long = redactEssentialPiiInText({ text });

      let redactedCount = 0;
      const [, ...redactedLines] = long.text
        .slice(0, long.text.length - close.length)
        .split(lineBreak);
      expect(redactedLines).toHaveLength(lines.length);
      for (const [index, { piece, before, line }] of lines.entries()) {
        const sent = [open, line, close].join(lineBreak);
        const short = redactEssentialPiiInText({ text: sent });
        redactedCount += short.redactedCount;
        const [, expected] = short.text.split(lineBreak);
        const inLong = redactedLines[index]!.replaceAll(FILLER, "");
        expect({ piece, before, redacted: inLong }).toEqual({
          piece,
          before,
          redacted: expected!.replaceAll(FILLER, ""),
        });
      }
      expect(long.redactedCount).toBe(redactedCount);
      expect(redactedCount).toBeGreaterThan(lines.length / 2);
    },
    60_000,
  );

  /** @scenario "A value on the cut between two slices of a long text is redacted whole" */
  it("reads the word before the cut that says what a number is", () => {
    const text = acrossCut({ value: "Aadhaar 234567890124", before: "Aadhaar ".length });
    expect(redactEssentialPiiInText({ text }).redactedCount).toBe(1);
    const withoutWord = acrossCut({ value: "Reading 234567890124", before: "Reading ".length });
    expect(redactEssentialPiiInText({ text: withoutWord }).redactedCount).toBe(0);
  });

  /** @scenario "An exception keeps its values in every slice of a long text" */
  it("keeps an excepted address in every slice", () => {
    const policy = policyOf({ exceptPatterns: ["help@example\\.com"] });
    const line = (address: string) => `help@example.com and ${address} ${FILLER}\n`;
    const count = 5_000;
    const { text, redactedCount } = redactStringNative({
      text: line("ana@example.com").repeat(count),
      policy,
      compiledPiiExceptions: compilePolicyPiiExceptions(policy),
    });
    expect(text).toBe(line("[EMAIL_ADDRESS]").repeat(count));
    expect(redactedCount).toBe(count);
  });

  /** @scenario "An exception keeps its values in every slice of a long text" */
  it("compares a value with the exceptions over it alone, however many there are", () => {
    const line = "user 11144477735@corp.example.com ok\n";
    const exceptPatterns = [/^.*@corp\.example\.com$/];
    const comparedIn = (count: number): number => {
      const text = line.repeat(count);
      let compared = 0;
      const filter = Array.prototype.filter;
      const spy = vi.spyOn(Array.prototype, "filter").mockImplementation(function (
        this: unknown[],
        ...input: Parameters<typeof filter>
      ) {
        compared += this.length;
        return filter.apply(this, input);
      });
      const result = redactEssentialPiiInText({ text, exceptPatterns });
      spy.mockRestore();
      expect(result).toEqual({ text, redactedCount: 0 });
      return compared;
    };
    const count = Math.ceil(LONG / line.length);
    expect(comparedIn(count)).toBeLessThan(20 * count);
  });

  /** @scenario "A long text gives other work a turn between its slices" */
  it("lets waiting work run before it is done, with the same result", async () => {
    const text = holding(values);
    let turns = 0;
    let isDone = false;
    const takeTurns = (): void => {
      if (isDone) return;
      turns += 1;
      setImmediate(takeTurns);
    };
    setImmediate(takeTurns);
    const result = await redactStringInTurns({ text, policy: policyOf() });
    isDone = true;
    expect(turns).toBeGreaterThan(2);
    expect(result).toEqual(redactStringNative({ text, policy: policyOf() }));
  });
});
