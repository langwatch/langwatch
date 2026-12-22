/**
 * @vitest-environment node
 * No account from a Claude address Claude did not vouch for (ADR-268 decision 3).
 * @see modules/auth/specs/sign-in-with-claude.feature
 */
import type { OrganizationApi, SignUpVerdict } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import {
  createBeforeUserCreateHook,
  NO_SIGN_UP_REQUEST_SCOPE,
  type SignUpPolicy,
} from "../../channels/http/http.better-auth-hooks.channel.ts";

function userCreateBefore() {
  const checkSignUp = vi.fn(async (): Promise<SignUpVerdict> => ({ allowed: true, via: "open" }));
  const screenSignUp = vi.fn<OrganizationApi["screenSignUp"]>(async () => ({ outcome: "off" }));
  const before = createBeforeUserCreateHook({
    policy: createApiFixture<SignUpPolicy>(
      { checkSignUp, recordSignUpRefusal: async () => undefined, screenSignUp },
      "SignUpPolicy",
    ),
    findGoverningConnections: async () => [],
    request: NO_SIGN_UP_REQUEST_SCOPE,
  });

  const create = ({ provider, emailVerified }: { provider: string; emailVerified: boolean }) =>
    Reflect.apply(before, null, [
      { email: "sam@acme.example", name: "Sam", emailVerified },
      { path: "/callback/:id", params: { id: provider } },
    ]);

  return { create, checkSignUp };
}

describe("user.create.before on a Claude callback", () => {
  describe("when Claude left the address unverified", () => {
    /** @scenario "A sign-up from an address Claude did not vouch for is refused" */
    it("refuses with the code the sign-in error page words, before any policy is asked", async () => {
      const { create, checkSignUp } = userCreateBefore();

      await expect(create({ provider: "claude", emailVerified: false })).rejects.toMatchObject({
        body: { code: "claude_address_unverified" },
      });
      expect(checkSignUp).not.toHaveBeenCalled();
    });
  });

  describe("when Claude vouched for the address", () => {
    /** @scenario "A new person signs in with Claude from a verified ID token alone" */
    it("lets the sign-up on to the installation's policy", async () => {
      const { create, checkSignUp } = userCreateBefore();

      await expect(create({ provider: "claude", emailVerified: true })).resolves.toBeUndefined();
      expect(checkSignUp).toHaveBeenCalled();
    });
  });

  describe("when another provider left the address unverified", () => {
    it("leaves that provider's sign-up as it was", async () => {
      const { create } = userCreateBefore();

      await expect(create({ provider: "github", emailVerified: false })).resolves.toBeUndefined();
    });
  });
});
