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

  describe("given setup changes that break a limit", () => {
    /** @scenario "A hook whose changes break a limit still succeeds, with its changes dropped and marked" */
    it("shows neither the changes nor the state", () => {
      const text = runNoteText({
        params: { loyaltyTier: "gold" },
        state: { accountId: "acct_42" },
        setupChanges: Array.from({ length: 51 }, (_, line) => `Created order ord_${line}`),
      });

      expect(text).toBe("Parameters: loyaltyTier=gold");
    });
  });
});
