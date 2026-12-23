import { describe, expect, it } from "vitest";

import { isClaudeIdTokenRequest } from "../claude-id-token-route.rules.ts";

const ID_TOKEN = { token: "header.payload.signature", nonce: "n" };

describe("isClaudeIdTokenRequest", () => {
  describe("given a Claude ID token posted straight to better-auth", () => {
    it.each([["/api/auth/sign-in/social"], ["/api/auth/link-social"]])(
      "refuses it on %s",
      (pathname) => {
        const body = { provider: "claude", idToken: ID_TOKEN };
        expect(isClaudeIdTokenRequest({ pathname, body })).toBe(true);
      },
    );
  });

  describe("given Claude's redirect sign-in or link", () => {
    it("lets it through: the code flow carries no ID token", () => {
      const body = { provider: "claude", callbackURL: "/" };
      expect(isClaudeIdTokenRequest({ pathname: "/api/auth/sign-in/social", body })).toBe(false);
      expect(isClaudeIdTokenRequest({ pathname: "/api/auth/link-social", body })).toBe(false);
    });
  });

  describe("given another provider's ID token", () => {
    it("leaves it to that provider's own rules", () => {
      const body = { provider: "google", idToken: ID_TOKEN };
      expect(isClaudeIdTokenRequest({ pathname: "/api/auth/sign-in/social", body })).toBe(false);
    });
  });

  describe("given a Claude ID token on any other route", () => {
    it("is not this rule's concern", () => {
      const body = { provider: "claude", idToken: ID_TOKEN };
      expect(isClaudeIdTokenRequest({ pathname: "/api/auth/sign-in/email", body })).toBe(false);
    });
  });
});
