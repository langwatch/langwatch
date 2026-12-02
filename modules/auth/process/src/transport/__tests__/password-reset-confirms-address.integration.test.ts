/**
 * @vitest-environment node
 * @see modules/auth/specs/email-confirmation.feature
 * The process's real Better Auth transport over one in-memory store: a completed reset proves the
 * mailbox its link went to, so it asks user to confirm that address; an unspent one asks nothing.
 */
import { randomUUID } from "node:crypto";

import { NO_SESSION_CLAIMS, type SsoMigrationCallbackApi } from "@langwatch/identity-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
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

async function unconfirmedHolder() {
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

  // user's operation, over the same rows: it confirms only the address the account still holds.
  const confirmations: { userId: string; email: string }[] = [];
  const users = createApiFixture<Pick<UserApi, "markEmailConfirmed">>({
    markEmailConfirmed: async ({ userId: id, email }) => {
      confirmations.push({ userId: id, email });
      const row = memory.db.User.find((user) => user.id === id);
      if (typeof row?.email !== "string" || row.email.toLowerCase() !== email.toLowerCase()) {
        return "not_held";
      }
      if (row.emailVerified) return "already_confirmed";
      row.emailVerified = true;
      return "confirmed";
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
      auth: { revokeAllBrowserSessions: async () => undefined } as never,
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
  const confirmed = () => memory.db.User.find((user) => user.id === userId)?.emailVerified;
  const credentialAccounts = () =>
    memory.db.Account.filter((account) => account.userId === userId).length;

  return { userId, post, sent, confirmed, confirmations, credentialAccounts };
}

describe("an account whose address is unconfirmed", () => {
  describe("when the person completes a reset from the link mailed to that address", () => {
    /** @scenario "Completing a mailed password reset confirms the address" */
    it("confirms that address and keeps the account's sign-in method", async () => {
      const holder = await unconfirmedHolder();

      await holder.post("/request-password-reset", { email: EMAIL });
      const mailed = holder.sent.at(-1);
      expect(mailed?.email).toBe(EMAIL);
      const reset = await holder.post("/reset-password", {
        token: mailed?.token,
        newPassword: NEW_PASSWORD,
      });

      expect(reset).toMatchObject({ status: 200 });
      expect(holder.confirmed()).toBe(true);
      expect(holder.confirmations).toEqual([{ userId: holder.userId, email: EMAIL }]);
      expect(holder.credentialAccounts()).toBe(1);
    });
  });

  describe("when a reset is requested and its link is never opened", () => {
    /** @scenario "A password reset that is requested but never completed leaves the address unconfirmed" */
    it("asks nothing of user and the address stays unconfirmed", async () => {
      const holder = await unconfirmedHolder();

      const requested = await holder.post("/request-password-reset", { email: EMAIL });

      expect(requested).toMatchObject({ status: 200 });
      expect(holder.sent).toHaveLength(1);
      expect(holder.confirmed()).toBe(false);
      expect(holder.confirmations).toEqual([]);
    });
  });

  describe("when a reset link that was already spent is opened again", () => {
    it("refuses the second spend and asks user nothing more", async () => {
      const holder = await unconfirmedHolder();
      await holder.post("/request-password-reset", { email: EMAIL });
      const token = holder.sent.at(-1)?.token;
      await holder.post("/reset-password", { token, newPassword: NEW_PASSWORD });

      const again = await holder.post("/reset-password", { token, newPassword: OLD_PASSWORD });

      expect(again).not.toMatchObject({ status: 200 });
      expect(holder.confirmed()).toBe(true);
      expect(holder.confirmations).toHaveLength(1);
    });
  });
});
