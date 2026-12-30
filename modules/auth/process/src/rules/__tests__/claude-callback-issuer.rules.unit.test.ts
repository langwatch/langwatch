import { describe, expect, it } from "vitest";

import { isClaudeCallbackWithoutIssuer } from "../claude-callback-issuer.rules.ts";

const CALLBACK = "/api/auth/callback/claude";

describe("isClaudeCallbackWithoutIssuer", () => {
  describe("when Claude's callback carries no iss", () => {
    /** @scenario "A Claude callback without an issuer goes no further" */
    it.each([
      ["no query at all", undefined],
      ["a query without iss", { code: "c", state: "s" }],
      ["an empty iss", { code: "c", state: "s", iss: "" }],
      ["a refusal without iss", { error: "access_denied", state: "s" }],
    ])("refuses %s", (_name, query) => {
      expect(isClaudeCallbackWithoutIssuer({ pathname: CALLBACK, query, body: undefined })).toBe(
        true,
      );
    });
  });

  describe("when Claude's callback carries iss", () => {
    it("lets it on to better-auth, which compares it to the issuer", () => {
      const query = { code: "c", state: "s", iss: "https://identity.anthropic.com/users" };
      expect(isClaudeCallbackWithoutIssuer({ pathname: CALLBACK, query, body: undefined })).toBe(
        false,
      );
    });

    it("reads a posted iss too", () => {
      const body = { code: "c", state: "s", iss: "https://identity.anthropic.com/users" };
      expect(isClaudeCallbackWithoutIssuer({ pathname: CALLBACK, query: {}, body })).toBe(false);
    });
  });

  describe("when the callback is another provider's", () => {
    it("leaves it alone: only Anthropic promises iss on every redirect", () => {
      expect(
        isClaudeCallbackWithoutIssuer({
          pathname: "/api/auth/callback/google",
          query: { code: "c", state: "s" },
          body: undefined,
        }),
      ).toBe(false);
    });
  });
});
