/**
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */
import { describe, expect, it } from "vitest";

import { runNoteText } from "../run-note.rules.ts";

describe("runNoteText", () => {
  describe("given an object parameter", () => {
    /** @scenario "The note prints object and list parameters as JSON and strings as they are" */
    it("prints the value as JSON", () => {
      const text = runNoteText({
        params: { customer: { tier: "gold", orders: 2 } },
        state: null,
        setupChanges: [],
      });

      expect(text).toBe('Parameters: customer={"tier":"gold","orders":2}');
      expect(text).not.toContain("[object Object]");
    });
  });

  describe("given a list parameter", () => {
    /** @scenario "The note prints object and list parameters as JSON and strings as they are" */
    it("prints the value as JSON", () => {
      const text = runNoteText({
        params: { orders: [{ id: "ord_7" }, "ord_8"] },
        state: null,
        setupChanges: [],
      });

      expect(text).toBe('Parameters: orders=[{"id":"ord_7"},"ord_8"]');
    });
  });

  describe("given a string parameter", () => {
    /** @scenario "The note prints object and list parameters as JSON and strings as they are" */
    it("prints the string as it is, without quotes", () => {
      const text = runNoteText({
        params: { loyaltyTier: "gold" },
        state: null,
        setupChanges: [],
      });

      expect(text).toBe("Parameters: loyaltyTier=gold");
    });
  });
});
