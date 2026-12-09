import { PII_TRUNCATION_MARKER } from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import { budgetedTextOf, storedTextOf } from "../pii-redaction-budget.rules.ts";

describe("budgetedTextOf", () => {
  describe("when the value fits what is left of the budget", () => {
    /** @scenario "A span past 1,000,000 characters keeps its first 1,000,000 redacted and the rest truncated" */
    it("sends it whole, uncut", () => {
      expect(budgetedTextOf({ text: "hello", used: 5, budget: 10 })).toEqual({
        sent: "hello",
        truncated: false,
      });
    });
  });

  describe("when the value crosses the budget", () => {
    /** @scenario "A span past 1,000,000 characters keeps its first 1,000,000 redacted and the rest truncated" */
    it("sends its head up to the budget and marks it cut", () => {
      expect(budgetedTextOf({ text: "abcdefgh", used: 7, budget: 10 })).toEqual({
        sent: "abc",
        truncated: true,
      });
    });
  });

  describe("when the budget is already spent", () => {
    /** @scenario "A span past 1,000,000 characters keeps its first 1,000,000 redacted and the rest truncated" */
    it("sends nothing of the value and marks it cut", () => {
      expect(budgetedTextOf({ text: "abc", used: 10, budget: 10 })).toEqual({
        sent: "",
        truncated: true,
      });
      expect(budgetedTextOf({ text: "abc", used: 12, budget: 10 })).toEqual({
        sent: "",
        truncated: true,
      });
    });

    it("keeps an empty value whole", () => {
      expect(budgetedTextOf({ text: "", used: 10, budget: 10 })).toEqual({
        sent: "",
        truncated: false,
      });
    });
  });

  describe("when the budget ends on the first half of a surrogate pair", () => {
    /** @scenario "The span budget never splits a surrogate pair" */
    it("leaves the whole pair out of what is sent", () => {
      const text = "ab😀cd";

      const budgeted = budgetedTextOf({ text, used: 0, budget: 3 });

      expect(budgeted).toEqual({ sent: "ab", truncated: true });
      expect(storedTextOf({ budgeted, cleared: null })).toBe(`ab${PII_TRUNCATION_MARKER}`);
    });

    /** @scenario "The span budget never splits a surrogate pair" */
    it("sends nothing when the pair is the first thing past the spent budget", () => {
      expect(budgetedTextOf({ text: "😀cd", used: 9, budget: 10 })).toEqual({
        sent: "",
        truncated: true,
      });
    });
  });

  describe("when the budget ends just after a surrogate pair", () => {
    /** @scenario "The span budget never splits a surrogate pair" */
    it("keeps the whole pair in what is sent", () => {
      expect(budgetedTextOf({ text: "ab😀cd", used: 0, budget: 4 })).toEqual({
        sent: "ab😀",
        truncated: true,
      });
    });
  });
});

describe("storedTextOf", () => {
  describe("when the value was sent whole", () => {
    /** @scenario "A span past 1,000,000 characters keeps its first 1,000,000 redacted and the rest truncated" */
    it("stores its clearing, or the value itself when the model left it as it was", () => {
      const budgeted = { sent: "call Maria", truncated: false };

      expect(storedTextOf({ budgeted, cleared: "call [PERSON]" })).toBe("call [PERSON]");
      expect(storedTextOf({ budgeted, cleared: null })).toBe("call Maria");
      expect(storedTextOf({ budgeted, cleared: undefined })).toBe("call Maria");
    });
  });

  describe("when the value was cut at the budget", () => {
    /** @scenario "A span past 1,000,000 characters keeps its first 1,000,000 redacted and the rest truncated" */
    it("stores its cleared head followed by the truncation marker", () => {
      const budgeted = { sent: "call Maria", truncated: true };

      expect(storedTextOf({ budgeted, cleared: "call [PERSON]" })).toBe(
        `call [PERSON]${PII_TRUNCATION_MARKER}`,
      );
    });

    /** @scenario "A span past 1,000,000 characters keeps its first 1,000,000 redacted and the rest truncated" */
    it("stores the truncation marker alone when nothing of it was sent", () => {
      expect(storedTextOf({ budgeted: { sent: "", truncated: true }, cleared: null })).toBe(
        PII_TRUNCATION_MARKER,
      );
    });
  });
});
