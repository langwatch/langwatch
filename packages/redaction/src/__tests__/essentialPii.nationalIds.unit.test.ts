import { describe, expect, it } from "vitest";

import { type RedactionPolicy, redactStringNative } from "../contentRedaction.ts";
import { findEssentialPii, redactEssentialPiiInText } from "../essentialPii.ts";
import { aadhaarValid, cpfValid, verhoeffValid } from "../nationalIds.ts";

/**
 * Spec: specs/data-privacy/pii-redaction.feature. Indian Aadhaar and Brazilian CPF numbers,
 * redacted only when their check digits prove them.
 */

/** Verhoeff-valid, first digit 2 to 9. */
const AADHAAR = "234567890124";
/** The same number with its check digit off by one. */
const BAD_AADHAAR = "234567890125";

const redact = (text: string) => redactEssentialPiiInText({ text }).text;

const STRICT: RedactionPolicy = {
  pii: { level: "strict", entities: [], exceptPatterns: [] },
  secrets: { enabled: false, customPatterns: [] },
};

describe("verhoeffValid", () => {
  it("accepts the textbook example and rejects a wrong check digit", () => {
    expect(verhoeffValid("2363")).toBe(true);
    expect(verhoeffValid("2364")).toBe(false);
  });

  it("rejects anything that is not all digits, the empty string included", () => {
    expect(verhoeffValid("23a3")).toBe(false);
    expect(verhoeffValid("")).toBe(false);
  });
});

describe("aadhaarValid", () => {
  it("accepts a valid number bare, spaced and hyphenated", () => {
    expect(aadhaarValid(AADHAAR)).toBe(true);
    expect(aadhaarValid("2345 6789 0124")).toBe(true);
    expect(aadhaarValid("2345-6789-0124")).toBe(true);
  });

  it("rejects a wrong check digit", () => {
    expect(aadhaarValid(BAD_AADHAAR)).toBe(false);
  });

  it("rejects a number starting with 0 or 1, which is never issued", () => {
    const checkDigitValid = ["0", "1"].flatMap((lead) =>
      Array.from({ length: 10 }, (_, digit) => `${lead}2345678901${digit}`).filter(verhoeffValid),
    );

    expect(checkDigitValid).toHaveLength(2);
    expect(checkDigitValid.filter(aadhaarValid)).toEqual([]);
  });

  it("rejects mixed separators", () => {
    expect(aadhaarValid("2345 6789-0124")).toBe(false);
  });
});

describe("cpfValid", () => {
  it("accepts a valid number plain and formatted", () => {
    expect(cpfValid("52998224725")).toBe(true);
    expect(cpfValid("529.982.247-25")).toBe(true);
    expect(cpfValid("123.456.789-09")).toBe(true);
  });

  it("rejects wrong check digits", () => {
    expect(cpfValid("529.982.247-26")).toBe(false);
  });

  it("rejects every all-same-digit number, though each passes the arithmetic", () => {
    for (let digit = 0; digit < 10; digit++) {
      expect(cpfValid(String(digit).repeat(11))).toBe(false);
    }
  });
});

describe("given free text holding an Aadhaar number", () => {
  describe("when it is written in its printed 4-4-4 groups with no context word", () => {
    /** @scenario "An Aadhaar number in its printed groups is redacted on its check digit alone" */
    it("redacts it on the check digit alone", () => {
      expect(redact("my id is 2345 6789 0124, thanks")).toBe("my id is [IN_AADHAAR], thanks");
      expect(redact("id 2345-6789-0124.")).toBe("id [IN_AADHAAR].");
    });

    /** @scenario "A grouped twelve-digit number that fails the Aadhaar check digit is left intact" */
    it("leaves a number whose check digit fails", () => {
      expect(redact("ref 2345 6789 0125 here")).toBe("ref 2345 6789 0125 here");
    });

    it("leaves the first twelve digits of a longer grouped number", () => {
      const found = findEssentialPii({
        text: "ref 2345 6789 0124 5555 here",
        entities: ["IN_AADHAAR"],
      });
      expect(found).toEqual([]);
    });
  });

  describe("when it is written bare with no context word", () => {
    it("leaves it, since many ids share a bare twelve-digit shape", () => {
      expect(redact(`order ${AADHAAR} shipped`)).toBe(`order ${AADHAAR} shipped`);
    });
  });

  describe("when the word Aadhaar stands next to it", () => {
    it("redacts it bare or grouped", () => {
      expect(redact(`Aadhaar: ${AADHAAR}`)).toBe("Aadhaar: [IN_AADHAAR]");
      expect(redact("Aadhaar 2345 6789 0124")).toBe("Aadhaar [IN_AADHAAR]");
    });
  });
});

describe("given free text holding a CPF", () => {
  it("redacts a valid one inside a sentence, plain or formatted", () => {
    expect(redact("O CPF dela é 123.456.789-09, ok?")).toBe("O CPF dela é [BR_CPF], ok?");
    expect(redact("cpf=52998224725;")).toBe("cpf=[BR_CPF];");
  });

  it("leaves one with wrong check digits", () => {
    expect(redact("cpf 529.982.247-26")).toBe("cpf 529.982.247-26");
  });

  /** @scenario "A CPF made of one repeated digit is left intact" */
  it("leaves one made of one repeated digit", () => {
    expect(redact("cpf 111.111.111-11 and 00000000000")).toBe("cpf 111.111.111-11 and 00000000000");
  });
});

describe("given the strict level's native pass", () => {
  describe("when the text holds national IDs, a card and a medical licence number", () => {
    /** @scenario "Strict redacts an Aadhaar number and a CPF with typed markers before the model runs" */
    it("writes a typed marker for each, the same as the essential level", () => {
      const text =
        "Aadhaar 2345 6789 0124, CPF 123.456.789-09, card 4111 1111 1111 1111, medical licence AB1234567";

      const { text: redacted, redactedCount } = redactStringNative({ text, policy: STRICT });

      expect(redacted).toBe(
        "Aadhaar [IN_AADHAAR], CPF [BR_CPF], card [CREDIT_CARD], medical licence [MEDICAL_LICENSE]",
      );
      expect(redactedCount).toBe(4);
    });
  });
});

describe("findEssentialPii", () => {
  it("reports where each requested identifier stands, without masking", () => {
    const text = "CPF 123.456.789-09 and Aadhaar 2345 6789 0124";

    expect(findEssentialPii({ text, entities: ["BR_CPF", "IN_AADHAAR"] })).toEqual([
      { start: 4, end: 18, entity: "BR_CPF" },
      { start: 31, end: 45, entity: "IN_AADHAAR" },
    ]);
    expect(findEssentialPii({ text, entities: ["EMAIL_ADDRESS"] })).toEqual([]);
  });
});
