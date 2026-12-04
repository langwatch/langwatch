/**
 * @vitest-environment node
 * @see modules/auth/specs/email-confirmation.feature
 * An adoption that lands between the session guard's check and the session's insert: the way in
 * it removed must not leave a session behind. Password: the real transport. Passkey: the guard on
 * Better Auth's real session hooks, the ceremony replayed on its path (no WebAuthn assertion here).
 */
import { randomUUID } from "node:crypto";

import { passkey as passkeyPlugin } from "@better-auth/passkey";
import { NO_SESSION_CLAIMS, type SsoMigrationCallbackApi } from "@langwatch/identity-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { usersOverMemory } from "@langwatch/user-process/testing";
import { hash } from "bcrypt";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuthEndpoint } from "better-auth/api";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { CredentialSessionGuard } from "../../channels/http/http.credential-session-guard.channel.ts";
import { MemoryAuthDatabase } from "../../repositories/memory/memory.auth.database.ts";
import { MemoryBetterAuthHooksRepository } from "../../repositories/memory/memory.better-auth-hooks.repository.ts";
import { providerAccountIssuer } from "../../rules/provider-account-issuer.rules.ts";
import { CredentialSignInPolicyService } from "../../services/credential-sign-in-policy.service.ts";
import {
  betterAuthTransportFor,
  browserSessionsOver,
} from "./better-auth-transport.test-helpers.ts";

const BASE_URL = "https://app.langwatch.test";
const PASSWORD = "a-password-set-before-the-proof";

/** The guard every credential ceremony passes, with no connection governing any address. */
const guard = () =>
  CredentialSessionGuard.create(
    CredentialSignInPolicyService.create({
      routing: null,
      connections: { getOrganization: async () => ({ organizationId: "org-absent" }) },
      recovery: { findGrants: async () => [] },
    }),
  );

/** A stranger's password on an unconfirmed address, signing in on the real transport. */
async function passwordSignIn({ adoptionLands }: { adoptionLands: boolean }) {
  const memory = MemoryAuthDatabase.create();
  const userId = `user-${randomUUID()}`;
  const email = `${userId}@company.test`;
  memory.db.User.push({
    id: userId,
    name: "Stranger",
    email,
    emailVerified: false,
    lastLoginAt: new Date(),
    passwordResetRequiredAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  memory.db.Account.push({
    id: `account-${userId}`,
    userId,
    providerAccountId: userId,
    provider: "credential",
    issuer: providerAccountIssuer({ connectionIssuer: undefined, provider: "credential" }),
    password: await hash(PASSWORD, 10),
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const sessions = browserSessionsOver({ memory });

  /** user's delete on the shared Account table, then auth's final revocation, as adoption runs. */
  const adoption = async () => {
    const credential = memory.db.Account.findIndex((row) => row.userId === userId);
    memory.db.Account.splice(credential, 1);
    await sessions.revokeAllBrowserSessions({ userId });
  };
  const transport = betterAuthTransportFor(
    {},
    {
      storage: memoryAdapter(memory.db),
      database: MemoryBetterAuthHooksRepository.create({ memory }),
      users: usersOverMemory().users,
      ssoMigration: createApiFixture<SsoMigrationCallbackApi>({
        decideAccountLink: async () => ({ kind: "not_migrating" }),
        // Asked inside the session-create hook, after the guard checked and before the insert.
        authorizeAndRecordAuthentication: async () => {
          if (adoptionLands) await adoption();
          return { action: "continue" };
        },
      }),
      mintClaims: { claimsForMint: async () => NO_SESSION_CLAIMS },
    },
  );

  const answer = await transport
    .handler(
      new Request(`${BASE_URL}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE_URL },
        body: JSON.stringify({ email, password: PASSWORD }),
      }),
    )
    .catch((error: unknown) => error);

  return { answer, sessions: memory.db.Session.filter((row) => row.userId === userId) };
}

/** A stranger's passkey, its ceremony replayed on the plugin's path in the plugin's order. */
async function passkeySignIn({ adoptionLands }: { adoptionLands: boolean }) {
  const userId = `user-${randomUUID()}`;
  const credentialID = `credential-${userId}`;
  const database: Record<"user" | "session" | "passkey", Record<string, unknown>[]> = {
    user: [
      {
        id: userId,
        email: `${userId}@company.test`,
        name: "Stranger",
        emailVerified: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ],
    session: [],
    passkey: [{ id: `passkey-${userId}`, userId, credentialID, publicKey: "key", counter: 0 }],
  };
  const sessionGuard = guard();
  const auth = betterAuth({
    baseURL: BASE_URL,
    secret: "test-secret-test-secret-test-secret",
    database: memoryAdapter(database),
    databaseHooks: {
      session: {
        create: {
          before: async (session, context) => {
            await sessionGuard.beforeSessionCreate({ userId: session.userId, context });
          },
          after: async (session, context) => {
            await sessionGuard.afterSessionCreate({ session, context });
          },
        },
      },
    },
    plugins: [
      {
        id: "passkey-ceremony-replay",
        // The plugin's own tables, so the replay reads the passkey row the plugin would.
        schema: passkeyPlugin().schema,
        endpoints: {
          verify: createAuthEndpoint(
            "/passkey/verify-authentication",
            { method: "POST", body: z.object({ response: z.object({ id: z.string() }) }) },
            async (ctx) => {
              const passkey = await ctx.context.adapter.findOne<{ userId: string }>({
                model: "passkey",
                where: [{ field: "credentialID", value: ctx.body.response.id }],
              });
              if (!passkey) throw new Error("the replay needs the passkey it verifies");
              // user's adoption commits here: the passkey row goes; no session exists to end yet.
              if (adoptionLands) database.passkey = [];
              const session = await ctx.context.internalAdapter.createSession(passkey.userId);
              return ctx.json({ session });
            },
          ),
        },
      },
    ],
  });

  const response = await auth.handler(
    new Request(`${BASE_URL}/api/auth/passkey/verify-authentication`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE_URL },
      body: JSON.stringify({ response: { id: credentialID } }),
    }),
  );
  const body = (await response.json().catch(() => ({}))) as { code?: string };

  return { status: response.status, code: body.code ?? null, sessions: database.session };
}

describe("given a stranger signing in to an unconfirmed account the owner's proof is adopting", () => {
  describe("when the adoption removes their password after the guard checked it", () => {
    /** @scenario "A sign-in an adoption overtakes keeps no session from the way in it removed" */
    it("deletes the session the password minted and refuses the sign-in", async () => {
      const { answer, sessions } = await passwordSignIn({ adoptionLands: true });

      expect({ answer, sessions }).toMatchObject({
        answer: { code: "identity_sign_in_refused" },
        sessions: [],
      });
    });

    it("signs the password in when no adoption lands", async () => {
      const { answer, sessions } = await passwordSignIn({ adoptionLands: false });

      expect({ status: (answer as Response).status, sessions: sessions.length }).toEqual({
        status: 200,
        sessions: 1,
      });
    });
  });

  describe("when the adoption removes their passkey after the plugin read it", () => {
    /** @scenario "A sign-in an adoption overtakes keeps no session from the way in it removed" */
    it("deletes the session the passkey minted and refuses the sign-in", async () => {
      await expect(passkeySignIn({ adoptionLands: true })).resolves.toEqual({
        status: 401,
        code: "PASSKEY_NOT_FOUND",
        sessions: [],
      });
    });

    it("signs the passkey in when no adoption lands", async () => {
      const { status, sessions } = await passkeySignIn({ adoptionLands: false });

      expect({ status, sessions: sessions.length }).toEqual({ status: 200, sessions: 1 });
    });
  });
});
