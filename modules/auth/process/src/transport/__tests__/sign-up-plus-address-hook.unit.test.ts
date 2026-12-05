/**
 * @vitest-environment node
 * The plus-address refusal on Better Auth's user-create paths (ADR-221): a governing connection
 * still admits a plain address, never a plus address off the allowlist.
 * @see specs/auth/sign-up-plus-address.feature
 */
import type { SignUpVerdict } from "@langwatch/organization-contract";
import { describe, expect, it, vi } from "vitest";

import { createBeforeUserCreateHook } from "../../channels/http/http.better-auth-hooks.channel.ts";

const PLUS_ADDRESS: SignUpVerdict = { allowed: false, reason: "plus_address" };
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

  const create = (email: string) => Reflect.apply(before, null, [{ email, name: "Dev" }, null]);

  return { create, checkSignUp };
}

describe("user.create.before for a plus address", () => {
  describe("when no connection governs the address", () => {
    /** @scenario "A first sign-in through an identity provider refuses a plus address" */
    it("refuses with the plus-address code the sign-in error page renders", async () => {
      const { create, checkSignUp } = userCreateBefore({ verdictFor: () => PLUS_ADDRESS });

      await expect(create("dev+ops@acme.example")).rejects.toMatchObject({
        body: { code: "auth_sign_up_plus_address" },
      });
      expect(checkSignUp).toHaveBeenCalledWith({ email: "dev+ops@acme.example" });
    });
  });

  describe("when a company SSO connection governs the address", () => {
    /** @scenario "A company SSO connection does not admit a plus address off the allowlist" */
    it("refuses the plus address and still admits the plain one", async () => {
      const { create } = userCreateBefore({
        verdictFor: (email) => (email.includes("+") ? PLUS_ADDRESS : RESTRICTED),
        governingConnections: [{ connectionId: "ssoc_acme", methodId: "ssoc_acme" }],
      });

      await expect(create("dev+ops@acme.example")).rejects.toMatchObject({
        body: { code: "auth_sign_up_plus_address" },
      });
      await expect(create("dev@acme.example")).resolves.toBeUndefined();
    });
  });
});
