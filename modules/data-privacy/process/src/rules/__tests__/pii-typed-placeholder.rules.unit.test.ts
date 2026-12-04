import { PII_MAPPING_ID_PATTERN } from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import {
  escapeTypedPlaceholders,
  mappingIdFor,
  restorePlaceholders,
  unescapeTypedPlaceholders,
} from "../pii-typed-placeholder.rules.ts";

describe("escapeTypedPlaceholders", () => {
  describe("when the text holds a typed placeholder", () => {
    it("adds _LITERAL so it no longer reads as a placeholder", () => {
      expect(escapeTypedPlaceholders("Send it to [ADDRESS_1] please")).toBe(
        "Send it to [ADDRESS_1_LITERAL] please",
      );
    });

    it("escapes every one in the text", () => {
      expect(escapeTypedPlaceholders("[NAME_1] and [EMAIL_12]")).toBe(
        "[NAME_1_LITERAL] and [EMAIL_12_LITERAL]",
      );
    });

    it("adds one more _LITERAL to text that was already escaped", () => {
      expect(escapeTypedPlaceholders("[NAME_1_LITERAL]")).toBe("[NAME_1_LITERAL_LITERAL]");
    });
  });

  describe("when the text holds nothing placeholder-shaped", () => {
    it.each(["[name_1]", "[NAME]", "[NAME_0]", "[1_NAME]", "plain text", "[NAME_1_LITERAL_x]"])(
      "leaves %s as it is",
      (text) => {
        expect(escapeTypedPlaceholders(text)).toBe(text);
      },
    );
  });
});

describe("unescapeTypedPlaceholders", () => {
  it("takes one _LITERAL off an escaped placeholder", () => {
    expect(unescapeTypedPlaceholders("[ADDRESS_1_LITERAL]")).toBe("[ADDRESS_1]");
    expect(unescapeTypedPlaceholders("[NAME_1_LITERAL_LITERAL]")).toBe("[NAME_1_LITERAL]");
  });

  it("leaves an issued placeholder as it is", () => {
    expect(unescapeTypedPlaceholders("[NAME_1] [NAME_2_LITERAL]")).toBe("[NAME_1] [NAME_2]");
  });

  it.each([
    "I am [NAME_1], not [ADDRESS_1_LITERAL_2]",
    "[NAME_1_LITERAL] then [NAME_1_LITERAL_LITERAL]",
    "nested [[EMAIL_3]] and [A_1_LITERAL_2_LITERAL]",
    "nothing here",
  ])("round-trips %s", (text) => {
    expect(unescapeTypedPlaceholders(escapeTypedPlaceholders(text))).toBe(text);
  });
});

describe("restorePlaceholders", () => {
  const mapping = { "[NAME_1]": "Alice", "[ADDRESS_1]": "Main street 1" };

  it("swaps a placeholder of the mapping for its value", () => {
    expect(restorePlaceholders({ text: "Hi [NAME_1]", mapping })).toBe("Hi Alice");
  });

  it("leaves a placeholder the mapping does not hold", () => {
    expect(restorePlaceholders({ text: "Hi [NAME_2]", mapping })).toBe("Hi [NAME_2]");
  });

  it("gives an escaped placeholder back as literal text, never its value", () => {
    expect(restorePlaceholders({ text: "Ship to [ADDRESS_1_LITERAL]", mapping })).toBe(
      "Ship to [ADDRESS_1]",
    );
  });

  it("does not restore inside a value it just put in", () => {
    const tricky = { "[NAME_1]": "[ADDRESS_1]" };
    expect(restorePlaceholders({ text: "[NAME_1]", mapping: tricky })).toBe("[ADDRESS_1]");
  });
});

describe("mappingIdFor", () => {
  describe("when the caller sent a mapping id", () => {
    it("keeps it", () => {
      expect(mappingIdFor({ sent: "pii_map_abcdefghijklmnopqrstuvwx" })).toBe(
        "pii_map_abcdefghijklmnopqrstuvwx",
      );
    });
  });

  describe("when the caller sent none", () => {
    it("issues a new random one each time", () => {
      const first = mappingIdFor({ sent: void 0 });
      const second = mappingIdFor({ sent: void 0 });
      expect(first).toMatch(PII_MAPPING_ID_PATTERN);
      expect(second).toMatch(PII_MAPPING_ID_PATTERN);
      expect(first).not.toBe(second);
    });
  });
});
