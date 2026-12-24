/** Which requests start a Claude sign-in or link (ADR-268 v4). */
import { describe, expect, it } from "vitest";

import { isClaudeSignInStart } from "../claude-sign-in-start.rules.ts";

describe("isClaudeSignInStart", () => {
  /** @scenario "With the flag off, a Claude sign-in or link started directly is refused" */
  it.each([
    ["/api/auth/sign-in/social", { provider: "claude" }],
    ["/api/auth/link-social", { provider: "claude" }],
    ["/api/auth/sign-in/oauth2", { providerId: "claude" }],
    ["/api/auth/oauth2/link", { providerId: "claude" }],
    ["/api/auth//sign-in/social/", { provider: "claude" }],
  ])("names %s for Claude a start", (pathname, body) => {
    expect(isClaudeSignInStart({ pathname, body })).toBe(true);
  });

  it.each([
    ["/api/auth/sign-in/social", { provider: "github" }],
    ["/api/auth/sign-in/oauth2", { providerId: "okta" }],
    ["/api/auth/sign-in/email", { provider: "claude" }],
    ["/api/auth/callback/claude", { provider: "claude" }],
    ["/api/auth/sign-in/social", null],
  ])("leaves %s with another provider or route alone", (pathname, body) => {
    expect(isClaudeSignInStart({ pathname, body })).toBe(false);
  });
});
