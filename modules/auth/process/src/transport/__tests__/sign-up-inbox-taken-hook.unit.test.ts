/**
 * @vitest-environment node
 * The taken-inbox refusal on Better Auth's user-create paths (ADR-221): a governing connection
 * never admits it, and the refusal names no account.
 * @see specs/auth/sign-up-one-account-per-inbox.feature
 */
import type { SignUpVerdict } from "@langwatch/organization-contract";
import { describe, expect, it, vi } from "vitest";

import { createBeforeUserCreateHook } from "../../channels/http/http.better-auth-hooks.channel.ts";

const TAKEN: SignUpVerdict = {
  allowed: false,
  reason: "inbox_taken",
  holderEmail: "dev@acme.example",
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
  const before = createBeforeUserCreateHook({ policy: { checkSignUp }, findGoverningConnections });

  const create = (email: string) => Reflect.apply(before, null, [{ email, name: "John" }, null]);

  return { create, checkSignUp };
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
  });

  describe("when a company SSO connection governs the address", () => {
    /** @scenario "A company SSO connection does not admit a taken inbox" */
    it("still refuses the taken inbox and admits an address it only restricts", async () => {
      const { create } = userCreateBefore({
        verdictFor: (email) => (email === "dev+ops@acme.example" ? TAKEN : RESTRICTED),
        governingConnections: [{ connectionId: "ssoc_acme", methodId: "ssoc_acme" }],
      });

      await expect(create("dev+ops@acme.example")).rejects.toMatchObject({
        body: { code: "auth_sign_up_inbox_taken" },
      });
      await expect(create("kim@acme.example")).resolves.toBeUndefined();
    });
  });
});
