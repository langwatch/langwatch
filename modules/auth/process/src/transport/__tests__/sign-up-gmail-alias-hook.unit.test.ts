/**
 * @vitest-environment node
 * The Gmail-spelling refusal on Better Auth's user-create paths (ADR-221 decision 10): a governing
 * connection never admits it, and the refusal names no account.
 * @see specs/auth/sign-up-gmail-alias.feature
 */
import type { SignUpVerdict } from "@langwatch/organization-contract";
import { describe, expect, it, vi } from "vitest";

import { createBeforeUserCreateHook } from "../../channels/http/http.better-auth-hooks.channel.ts";

const GMAIL_ALIAS: SignUpVerdict = {
  allowed: false,
  reason: "gmail_alias",
  holderEmail: "john@gmail.com",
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

describe("user.create.before for a Gmail spelling of an existing mailbox", () => {
  describe("when no connection governs the address", () => {
    /** @scenario "Every sign-up door refuses a Gmail spelling of an existing mailbox" */
    it("refuses with the Gmail code the sign-in error page renders, naming no account", async () => {
      const { create, checkSignUp } = userCreateBefore({ verdictFor: () => GMAIL_ALIAS });

      const refusal: unknown = await create("j.ohn@gmail.com").catch((error: unknown) => error);

      expect(refusal).toMatchObject({
        body: { code: "auth_sign_up_gmail_alias", message: "auth_sign_up_gmail_alias" },
      });
      const { body, message } = refusal as { body: unknown; message: string };
      expect(JSON.stringify(body)).not.toContain("john@gmail.com");
      expect(message).not.toContain("john@gmail.com");
      expect(checkSignUp).toHaveBeenCalledWith({ email: "j.ohn@gmail.com" });
    });
  });

  describe("when a company SSO connection governs the address", () => {
    it("still refuses the Gmail spelling and admits an address it only restricts", async () => {
      const { create } = userCreateBefore({
        verdictFor: (email) => (email === "j.ohn@gmail.com" ? GMAIL_ALIAS : RESTRICTED),
        governingConnections: [{ connectionId: "ssoc_acme", methodId: "ssoc_acme" }],
      });

      await expect(create("j.ohn@gmail.com")).rejects.toMatchObject({
        body: { code: "auth_sign_up_gmail_alias" },
      });
      await expect(create("dev@acme.example")).resolves.toBeUndefined();
    });
  });
});
