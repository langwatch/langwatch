import { describe, expect, it } from "vitest";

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
