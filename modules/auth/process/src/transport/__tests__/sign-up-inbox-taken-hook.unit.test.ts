/**
 * @vitest-environment node
 * The taken-inbox refusal on Better Auth's user-create paths (ADR-221): a governing connection
 * never admits it, and the refusal names no account.
 * @see specs/auth/sign-up-one-account-per-inbox.feature
 */
import type { OrganizationApi, SignUpVerdict } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import {
  createBeforeUserCreateHook,
  NO_SIGN_UP_REQUEST_SCOPE,
  type SignUpPolicy,
} from "../../channels/http/http.better-auth-hooks.channel.ts";

const TAKEN: SignUpVerdict = {
  allowed: false,
  reason: "inbox_taken",
  holderEmail: "dev@acme.example",
  holderUserId: "user_holder",
};
const RESTRICTED: SignUpVerdict = { allowed: false, reason: "invite_only" };

function userCreateBefore({
  verdictFor,
  governingConnections = [],
}: {
  verdictFor: (email: string) => SignUpVerdict;
  governingConnections?: readonly { connectionId: string; methodId: string }[];
}) {
  const checkSignUp = vi.fn(async ({ email }: { email: string }) => verdictFor(email));
  const findGoverningConnections = vi.fn(async () => governingConnections);
  const screenSignUp = vi.fn<OrganizationApi["screenSignUp"]>(async () => ({
    outcome: "off",
  }));
  const before = createBeforeUserCreateHook({
    // The before hook links nothing: an account-link call here throws by name.
    policy: createApiFixture<SignUpPolicy>(
      { checkSignUp, recordSignUpRefusal: async () => undefined, screenSignUp },
      "SignUpPolicy",
    ),
    findGoverningConnections,
    request: NO_SIGN_UP_REQUEST_SCOPE,
  });

  const create = (email: string) => Reflect.apply(before, null, [{ email, name: "John" }, null]);

  return { create, checkSignUp, screenSignUp };
}

describe("user.create.before for an inbox an account holds", () => {
  describe("when no connection governs the address", () => {
    /** @scenario "A first sign-in through an identity provider refuses a taken inbox" */
    it("refuses with the code the sign-in error page renders, naming no account", async () => {
      const { create, checkSignUp } = userCreateBefore({ verdictFor: () => TAKEN });

      const refusal: unknown = await create("dev+ops@acme.example").catch(
        (error: unknown) => error,
      );

      expect(refusal).toMatchObject({
        body: { code: "auth_sign_up_inbox_taken", message: "auth_sign_up_inbox_taken" },
      });
      const { body, message } = refusal as { body: unknown; message: string };
      expect(JSON.stringify(body)).not.toContain("dev@acme.example");
      expect(message).not.toContain("dev@acme.example");
      expect(checkSignUp).toHaveBeenCalledWith({ email: "dev+ops@acme.example" });
    });

    /** @scenario "A sign-up refused for a taken inbox is never screened" */
    it("never asks the sign-up screening, so the decision model never sees it", async () => {
      const { create, screenSignUp } = userCreateBefore({ verdictFor: () => TAKEN });

      await expect(create("dev+ops@acme.example")).rejects.toMatchObject({
        body: { code: "auth_sign_up_inbox_taken" },
      });
      expect(screenSignUp).not.toHaveBeenCalled();
    });
  });

  describe("when a company SSO connection governs the address", () => {
    /** @scenario "A company SSO connection does not admit a taken inbox" */
    it("still refuses the taken inbox and admits an address it only restricts", async () => {
      const { create, screenSignUp } = userCreateBefore({
        verdictFor: (email) => (email === "dev+ops@acme.example" ? TAKEN : RESTRICTED),
        governingConnections: [{ connectionId: "ssoc_acme", methodId: "ssoc_acme" }],
      });

      await expect(create("dev+ops@acme.example")).rejects.toMatchObject({
        body: { code: "auth_sign_up_inbox_taken" },
      });
      await expect(create("kim@acme.example")).resolves.toBeUndefined();
      expect(screenSignUp).toHaveBeenCalledTimes(1);
    });
  });
});
