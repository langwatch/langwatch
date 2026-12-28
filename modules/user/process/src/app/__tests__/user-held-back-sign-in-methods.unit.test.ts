/**
 * @vitest-environment node
 * Settings' Connect menu asks the server what a release flag holds back, so it agrees with the
 * rail and the link route, which read the flag for the whole deployment (ADR-268 decision 11).
 * @see modules/auth/specs/sign-in-with-claude.feature
 */
import { describe, expect, it, vi } from "vitest";

import { createUserTestApp, createUserTestAuth } from "./user.fixture.ts";

describe("findHeldBackSignInMethods", () => {
  describe("given auth holds Claude back", () => {
    /** @scenario "With the flag off, Settings does not offer Claude in the Connect menu" */
    it("answers Claude, as auth decided it for the whole deployment", async () => {
      const auth = Object.assign(createUserTestAuth("google"), {
        findHeldBackSocialMethodIds: vi.fn(async () => ["claude"]),
      });
      const app = createUserTestApp({ dependencies: { auth } });

      expect(await app.findHeldBackSignInMethods()).toEqual(["claude"]);
      expect(auth.findHeldBackSocialMethodIds).toHaveBeenCalledOnce();
    });
  });
});
