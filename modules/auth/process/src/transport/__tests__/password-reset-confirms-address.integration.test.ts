/**
 * @vitest-environment node
 * @see modules/auth/specs/email-confirmation.feature
 * The process's real Better Auth transport over one in-memory store: a completed reset proves
 * the mailbox its link went to, so it asks user to adopt the account by it; an unspent one asks
 * nothing.
 */
import { randomUUID } from "node:crypto";

import type { AuthApi } from "@langwatch/auth-contract";
import { NO_SESSION_CLAIMS, type SsoMigrationCallbackApi } from "@langwatch/identity-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { EmailConfirmationOutcome, UserApi } from "@langwatch/user-contract";
import { hash } from "bcrypt";
import { memoryAdapter } from "better-auth/adapters/memory";
import { describe, expect, it } from "vitest";

import { MemoryAuthDatabase } from "../../repositories/memory/memory.auth.database.ts";
import { MemoryBetterAuthHooksRepository } from "../../repositories/memory/memory.better-auth-hooks.repository.ts";
import { providerAccountIssuer } from "../../rules/provider-account-issuer.rules.ts";
import { betterAuthTransportFor } from "./better-auth-transport.test-helpers.ts";

const BASE_URL = "https://app.langwatch.test";
const EMAIL = "holder@company.test";
const OLD_PASSWORD = "the-old-password-1";
const NEW_PASSWORD = "the-new-password-2";

async function holder({ outcome = "confirmed" }: { outcome?: EmailConfirmationOutcome } = {}) {
  const memory = MemoryAuthDatabase.create();
  const userId = `user-${randomUUID()}`;
  memory.db.User.push({
    id: userId,
    name: "Holder",
    email: EMAIL,
    emailVerified: false,
    lastLoginAt: new Date(),
    passwordResetRequiredAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  memory.db.Account.push({
    id: `account-${randomUUID()}`,
    userId,
    providerAccountId: userId,
    provider: "credential",
    issuer: providerAccountIssuer({ connectionIssuer: undefined, provider: "credential" }),
    password: await hash(OLD_PASSWORD, 10),
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  // user's own operation decides what the reset adopts (its tests); auth asks, in order.
  const asked: string[] = [];
  const adoptions: { userId: string; email: string }[] = [];
  const users = createApiFixture<Pick<UserApi, "adoptByPasswordReset">>({
    adoptByPasswordReset: async (input) => {
      asked.push("adoptByPasswordReset");
      adoptions.push(input);
      return outcome;
    },
  });
  const auth = createApiFixture<Pick<AuthApi, "revokeAllBrowserSessions">>({
    revokeAllBrowserSessions: async () => {
      asked.push("revokeAllBrowserSessions");
    },
  });

  const sent: { email: string; token: string }[] = [];
  const transport = betterAuthTransportFor(
    {},
    {
      storage: memoryAdapter(memory.db),
      database: MemoryBetterAuthHooksRepository.create({ memory }),
      sendResetPassword: async (mail) => {
        sent.push(mail);
      },
      auth: auth as AuthApi,
      users: users as UserApi,
      ssoMigration: createApiFixture<SsoMigrationCallbackApi>({
        decideAccountLink: async () => ({ kind: "not_migrating" }),
        authorizeAndRecordAuthentication: async () => ({ action: "continue" }),
      }),
      mintClaims: { claimsForMint: async () => NO_SESSION_CLAIMS },
    },
  );

  const post = async (path: string, body: unknown): Promise<unknown> => {
    try {
      return await transport.handler(
        new Request(`${BASE_URL}/api/auth${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: BASE_URL },
          body: JSON.stringify(body),
        }),
      );
    } catch (error) {
      return error;
    }
  };
  const credentialAccounts = () =>
    memory.db.Account.filter((account) => account.userId === userId).length;

  return { userId, post, sent, asked, adoptions, credentialAccounts };
}

describe("an account whose address is unconfirmed", () => {
  describe("when the person completes a reset from the link mailed to that address", () => {
    /** @scenario "Completing a mailed password reset confirms the address" */
    it("asks user to adopt it by the reset, keeping the new password, before ending its sessions", async () => {
      const account = await holder();

      await account.post("/request-password-reset", { email: EMAIL });
      const mailed = account.sent.at(-1);
      expect(mailed?.email).toBe(EMAIL);
      const reset = await account.post("/reset-password", {
        token: mailed?.token,
        newPassword: NEW_PASSWORD,
      });

      expect(reset).toMatchObject({ status: 200 });
      expect(account.adoptions).toEqual([{ userId: account.userId, email: EMAIL }]);
      expect(account.asked).toEqual(["adoptByPasswordReset", "revokeAllBrowserSessions"]);
      expect(account.credentialAccounts()).toBe(1);
    });
  });

  describe("when a reset is requested and its link is never opened", () => {
    /** @scenario "A password reset that is requested but never completed leaves the address unconfirmed" */
    it("asks nothing of user, so nothing is confirmed or dropped", async () => {
      const account = await holder();

      const requested = await account.post("/request-password-reset", { email: EMAIL });

      expect(requested).toMatchObject({ status: 200 });
      expect(account.sent).toHaveLength(1);
      expect(account.asked).toEqual([]);
    });
  });

  describe("when a reset link that was already spent is opened again", () => {
    it("refuses the second spend and asks user nothing more", async () => {
      const account = await holder();
      await account.post("/request-password-reset", { email: EMAIL });
      const token = account.sent.at(-1)?.token;
      await account.post("/reset-password", { token, newPassword: NEW_PASSWORD });

      const again = await account.post("/reset-password", { token, newPassword: OLD_PASSWORD });

      expect(again).not.toMatchObject({ status: 200 });
      expect(account.adoptions).toHaveLength(1);
    });
  });
});

describe("an account whose address is already confirmed", () => {
  describe("when the person completes a reset", () => {
    /** @scenario "A completed password reset of a confirmed account keeps every way in" */
    it("asks the same adoption, which user answers already_confirmed, and the reset succeeds", async () => {
      const account = await holder({ outcome: "already_confirmed" });

      await account.post("/request-password-reset", { email: EMAIL });
      const reset = await account.post("/reset-password", {
        token: account.sent.at(-1)?.token,
        newPassword: NEW_PASSWORD,
      });

      expect(reset).toMatchObject({ status: 200 });
      expect(account.asked).toEqual(["adoptByPasswordReset", "revokeAllBrowserSessions"]);
    });
  });
});
