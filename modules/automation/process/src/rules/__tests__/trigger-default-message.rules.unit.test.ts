import { describe, expect, it } from "vitest";

import { capDefaultMessage, MAX_DEFAULT_MESSAGE_CHARS } from "../trigger-default-message.rules.ts";

describe("capDefaultMessage", () => {
  describe("given a 100,000-character configured message", () => {
    /** @scenario "A long configured message on a default digest stays under Slack's limit" */
    it("cuts it to 3,000 characters and marks the cut", () => {
      const capped = capDefaultMessage("m".repeat(100_000));

      expect(capped).toBe(`${"m".repeat(MAX_DEFAULT_MESSAGE_CHARS)}…`);
    });

    /** @scenario "A long configured message on a default digest stays under Slack's limit" */
    it("never splits an emoji in half at the cut", () => {
      const capped = capDefaultMessage(`${"m".repeat(MAX_DEFAULT_MESSAGE_CHARS - 1)}😀tail`);

      expect(capped).toBe(`${"m".repeat(MAX_DEFAULT_MESSAGE_CHARS - 1)}…`);
    });
  });

  describe("given a short or missing message", () => {
    it("leaves it as written", () => {
      expect(capDefaultMessage("short")).toBe("short");
      expect(capDefaultMessage(null)).toBe("");
    });
  });
});
