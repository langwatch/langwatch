/**
 * @vitest-environment node
 * @see modules/auth/specs/email-confirmation.feature
 * user's real adoption landing between the guard's check and the session's insert, over the tables
 * Better Auth reads: the way in it removed must leave no session. Password: the real transport.
 * Passkey: the guard on Better Auth's real session hooks, the ceremony replayed on its path.
 */
import { randomUUID } from "node:crypto";

import { passkey as passkeyPlugin } from "@better-auth/passkey";
import type { AuthApi } from "@langwatch/auth-contract";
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
const NEW_PASSWORD = "the-password-the-owner-reset-to";
/** What user's real adoption answers when it removes one way in and confirms the address. */
const ADOPTED = { outcome: "adopted", droppedWaysIn: 1, removedAccountIds: expect.any(Array) };

type StoredRows = Record<string, unknown>[];

/** The guard every credential ceremony passes, with no connection governing any address. */
const guard = () =>
  CredentialSessionGuard.create(
    CredentialSignInPolicyService.create({
      routing: null,
      connections: { getOrganization: async () => ({ organizationId: "org-absent" }) },
      recovery: { findGrants: async () => [] },
    }),
  );

type Overtaking = "adoption" | "reset";

/** A stranger's password on an unconfirmed address, signing in on the real transport. */
async function passwordSignIn({
  overtakenBy,
  resetFirst = false,
  password = PASSWORD,
}: {
  overtakenBy?: Overtaking;
  resetFirst?: boolean;
  password?: string;
}) {
  const memory = MemoryAuthDatabase.create();
  // user's people and sign-in methods live on Better Auth's tables: one store, as in Postgres.
  const userModule = usersOverMemory({ tables: memory.db });
  const userId = `user-${randomUUID()}`;
  const email = `stranger-${randomUUID()}@company.test`;
  userModule.signInMethods.signUpWrittenByBetterAuth({ id: userId, name: "Stranger", email });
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
  // The owner's single sign-on link: the proof the adoption keeps.
  const { provider, providerAccountId } = userModule.signInMethods.linkProvider({
    userId,
    provider: "sso-acme",
  });
  const vouchedBy = { provider, providerAccountId };
  const sessions = browserSessionsOver({ memory });
  // Its own client address: the reset door meters requests per address and client.
  const client = `10.1.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const sent: { token: string }[] = [];
  const resets: unknown[] = [];
  const adoptions: unknown[] = [];

  /** The owner's arrival, in order: sessions ended, user's adoption, sessions ended, confirmed. */
  const adoption = async () => {
    await sessions.revokeAllBrowserSessions({ userId });
    const adopted = await userModule.users.adoptByFederatedSignIn({
      userId,
      email,
      vouchedBy,
      vouchingLinkWritten: true,
    });
    if (adopted.droppedWaysIn > 0) await sessions.revokeAllBrowserSessions({ userId });
    await userModule.users.markEmailConfirmed({ userId, email });
    return adopted;
  };
  const transport = betterAuthTransportFor(
    {},
    {
      storage: memoryAdapter(memory.db),
      database: MemoryBetterAuthHooksRepository.create({ memory }),
      users: userModule.users,
      auth: createApiFixture<Pick<AuthApi, "revokeAllBrowserSessions">>({
        revokeAllBrowserSessions: (input) => sessions.revokeAllBrowserSessions(input),
      }) as AuthApi,
      sendResetPassword: async (mail) => {
        sent.push(mail);
      },
      ssoMigration: createApiFixture<SsoMigrationCallbackApi>({
        decideAccountLink: async () => ({ kind: "not_migrating" }),
        // Asked inside the session-create hook, after the guard checked and before the insert.
        // The reset's own session passes here too; only the sign-in's is overtaken.
        authorizeAndRecordAuthentication: async () => {
          const landing = overtakenBy;
          overtakenBy = undefined;
          if (landing === "adoption") adoptions.push(await adoption());
          if (landing === "reset") resets.push(await reset());
          return { action: "continue" };
        },
      }),
      mintClaims: { claimsForMint: async () => NO_SESSION_CLAIMS },
    },
  );
  const post = (path: string, body: unknown): Promise<unknown> =>
    transport
      .handler(
        new Request(`${BASE_URL}/api/auth${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: BASE_URL,
            "x-forwarded-for": client,
          },
          body: JSON.stringify(body),
        }),
      )
      .catch((error: unknown) => error);
  const owners = new Set<string>();
  /** The owner's reset on the same transport: password replaced, sessions ended, theirs minted. */
  const reset = async () => {
    await post("/request-password-reset", { email });
    const answer = await post("/reset-password", {
      token: sent.at(-1)?.token,
      newPassword: NEW_PASSWORD,
    });
    for (const row of memory.db.Session) if (row.userId === userId) owners.add(row.id);
    return (answer as Response).status;
  };
  if (resetFirst) resets.push(await reset());

  const answer = await post("/sign-in/email", { email, password });

  const signedIn = memory.db.Session.filter((row) => row.userId === userId && !owners.has(row.id));
  const held = {
    password: memory.db.Account.some(
      (row) => row.userId === userId && row.provider === "credential",
    ),
    confirmed: memory.db.User.find((row) => row.id === userId)?.emailVerified,
  };
  return { answer, resets, adoptions, held, sessions: signedIn };
}

/** A stranger's passkey, its ceremony replayed on the plugin's path in the plugin's order. */
async function passkeySignIn({ adoptionLands }: { adoptionLands: boolean }) {
  const userId = `user-${randomUUID()}`;
  const email = `${userId}@company.test`;
  const credentialID = `credential-${userId}`;
  const database: Record<"User" | "Account" | "passkey" | "twoFactor" | "session", StoredRows> = {
    User: [],
    Account: [],
    passkey: [],
    twoFactor: [],
    session: [],
  };
  // One store for both modules: user's rows on the tables the replay's Better Auth reads.
  const userModule = usersOverMemory({ tables: database });
  userModule.signInMethods.signUpWrittenByBetterAuth({ id: userId, name: "Stranger", email });
  database.passkey.push({
    id: `passkey-${userId}`,
    userId,
    credentialID,
    publicKey: "key",
    counter: 0,
  });
  const { provider, providerAccountId } = userModule.signInMethods.linkProvider({
    userId,
    provider: "sso-acme",
  });
  const vouchedBy = { provider, providerAccountId };
  const adoptions: unknown[] = [];
  const sessionGuard = guard();
  const auth = betterAuth({
    baseURL: BASE_URL,
    secret: "test-secret-test-secret-test-secret",
    database: memoryAdapter(database),
    user: { modelName: "User" },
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
              if (adoptionLands) {
                adoptions.push(
                  await userModule.users.adoptByFederatedSignIn({
                    userId,
                    email,
                    vouchedBy,
                    vouchingLinkWritten: true,
                  }),
                );
                await userModule.users.markEmailConfirmed({ userId, email });
              }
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

  return {
    status: response.status,
    code: body.code ?? null,
    sessions: database.session,
    adoptions,
  };
}

describe("given a stranger signing in to an unconfirmed account the owner's proof is adopting", () => {
  describe("when the adoption removes their password after the guard checked it", () => {
    /** @scenario "A sign-in an adoption overtakes keeps no session from the way in it removed" */
    it("deletes the session the password minted and refuses the sign-in", async () => {
      const { answer, adoptions, held, sessions } = await passwordSignIn({
        overtakenBy: "adoption",
      });

      expect({ answer, adoptions, held, sessions }).toMatchObject({
        answer: { code: "identity_sign_in_refused" },
        adoptions: [ADOPTED],
        held: { password: false, confirmed: true },
        sessions: [],
      });
    });

    it("signs the password in when no adoption lands", async () => {
      const { answer, sessions } = await passwordSignIn({});

      expect({ status: (answer as Response).status, sessions: sessions.length }).toEqual({
        status: 200,
        sessions: 1,
      });
    });
  });

  describe("when the owner's reset replaces their password after the guard checked it", () => {
    /** @scenario "A sign-in with the password a reset replaced keeps no session" */
    it("deletes the session the old password minted and refuses the sign-in", async () => {
      const { answer, resets, sessions } = await passwordSignIn({ overtakenBy: "reset" });

      expect({ answer, resets, sessions }).toMatchObject({
        answer: { code: "identity_sign_in_refused" },
        resets: [200],
        sessions: [],
      });
    });

    /** @scenario "A sign-in with the password a reset replaced keeps no session" */
    it("signs the new password in once the reset is done", async () => {
      const { answer, resets, sessions } = await passwordSignIn({
        resetFirst: true,
        password: NEW_PASSWORD,
      });

      expect({ status: (answer as Response).status, resets, sessions: sessions.length }).toEqual({
        status: 200,
        resets: [200],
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
        adoptions: [ADOPTED],
      });
    });

    it("signs the passkey in when no adoption lands", async () => {
      const { status, sessions } = await passkeySignIn({ adoptionLands: false });

      expect({ status, sessions: sessions.length }).toEqual({ status: 200, sessions: 1 });
    });
  });
});
