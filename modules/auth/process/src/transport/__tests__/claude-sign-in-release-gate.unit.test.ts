/**
 * The deployment's own Better Auth instance asks what is offered before a Claude start: the
 * refusal is wired into the hook chain, not only exported beside it.
 * @see modules/auth/specs/sign-in-with-claude.feature
 */
import { describe, expect, it } from "vitest";

import { betterAuthTransportFor } from "./better-auth-transport.test-helpers.ts";

const startClaude = async (offered: readonly string[]) => {
  const response = await betterAuthTransportFor(
    {},
    {
      offeredSocialMethodIds: async () => offered,
    },
  ).handler(
    new Request("https://app.langwatch.test/api/auth/sign-in/social", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "claude", callbackURL: "/" }),
    }),
  );
  return { status: response.status, body: (await response.json()) as { code?: string } };
};

describe("the deployment's Better Auth instance", () => {
  describe("given Claude is not offered", () => {
    /** @scenario "With the flag off, a Claude sign-in or link started directly is refused" */
    it("refuses a Claude start with CLAUDE_SIGN_IN_UNAVAILABLE", async () => {
      const { status, body } = await startClaude(["google"]);

      expect(status).toBe(403);
      expect(body.code).toBe("CLAUDE_SIGN_IN_UNAVAILABLE");
    });
  });

  describe("given Claude is offered", () => {
    it("leaves the start to better-auth", async () => {
      const { body } = await startClaude(["google", "claude"]);

      expect(body.code).not.toBe("CLAUDE_SIGN_IN_UNAVAILABLE");
    });
  });
});
