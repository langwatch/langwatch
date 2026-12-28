/**
 * @vitest-environment node
 * A Claude callback without `iss` is refused before better-auth handles it (ADR-268 decision 4):
 * the real better-auth request pipeline with the before-hook this channel mounts.
 * @see modules/auth/specs/sign-in-with-claude.feature
 */
import { normalizedRequestPathname } from "@langwatch/auth-contract";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuthMiddleware } from "better-auth/api";
import { describe, expect, it } from "vitest";

import { refuseClaudeCallbackWithoutIssuer } from "../http.better-auth.channel.ts";

const BASE_URL = "http://localhost:3000";
const ERROR_PAGE = `${BASE_URL}/auth/error`;

function buildAuth() {
  return betterAuth({
    baseURL: BASE_URL,
    secret: "test-secret-test-secret-test-secret",
    database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        refuseClaudeCallbackWithoutIssuer({
          pathname: normalizedRequestPathname(ctx.request?.url ?? ""),
          query: ctx.query,
          body: ctx.body,
          redirect: (target) => ctx.redirect(target),
          errorPageUrl: ERROR_PAGE,
        });
      }),
    },
  });
}

const callback = (query: string) =>
  buildAuth().handler(
    new Request(`${BASE_URL}/api/auth/callback/claude?${query}`, { redirect: "manual" }),
  );

describe("the before-hook on Claude's callback", () => {
  describe("when the callback carries no iss", () => {
    /** @scenario "A Claude callback without an issuer goes no further" */
    it.each([
      ["a code", "code=c&state=s"],
      ["a refusal", "error=access_denied&state=s"],
    ])("sends %s to the error screen with issuer_missing", async (_name, query) => {
      const response = await callback(query);

      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(`${ERROR_PAGE}?error=issuer_missing`);
    });
  });

  describe("when the callback carries iss", () => {
    it("lets better-auth handle it", async () => {
      const response = await callback(
        `code=c&state=s&iss=${encodeURIComponent("https://identity.anthropic.com/users")}`,
      );

      expect(response.headers.get("location") ?? "").not.toContain("issuer_missing");
    });
  });
});
