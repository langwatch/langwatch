/**
 * @vitest-environment node
 * @see modules/auth/specs/email-confirmation.feature
 * Real Better Auth transport, real user module and auth's real revocation, each over its own memory
 * store (one table in Postgres, so the account is seeded in both): a reset ends sessions, adopts.
 */
import { randomUUID } from "node:crypto";

import type { AuthApi } from "@langwatch/auth-contract";
import {
  type RetireWaysInAfterAdoptionInput,
  NO_SESSION_CLAIMS,
  type SsoMigrationCallbackApi,
} from "@langwatch/identity-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import { usersOverMemory } from "@langwatch/user-process/testing";
import { hash } from "bcrypt";
import { memoryAdapter } from "better-auth/adapters/memory";
import { describe, expect, it } from "vitest";

import { MemoryAuthDatabase } from "../../repositories/memory/memory.auth.database.ts";
import { MemoryBetterAuthHooksRepository } from "../../repositories/memory/memory.better-auth-hooks.repository.ts";
import { providerAccountIssuer } from "../../rules/provider-account-issuer.rules.ts";
import {
  betterAuthTransportFor,
  browserSessionsOver,
  seedLiveSession,
} from "./better-auth-transport.test-helpers.ts";

const BASE_URL = "https://app.langwatch.test";
const OLD_PASSWORD = "the-old-password-1";
const NEW_PASSWORD = "the-new-password-2";

type Fault = "none" | "sessions" | "adoption" | "second-ending";

/** A stranger's account on the holder's address: a password, passkey, GitHub link and session. */
async function holder({
  addressConfirmed = false,
  fault = "none",
  retired = 0,
  identityFailures = 0,
  complete = true,
  identityConfirmsFirst = false,
  factAppendsRefused = false,
}: {
  addressConfirmed?: boolean;
  /** User's fact outbox refuses every append made once the account is seeded. */
  factAppendsRefused?: boolean;
  /** Identity's projection marks the address confirmed on the row as it verifies the proof. */
  identityConfirmsFirst?: boolean;
  fault?: Fault;
  /** How many ways in identity answers it retired. */
  retired?: number;
  /** Whether identity answers that none the adoption removed is left live. */
  complete?: boolean;
  /** How many of identity's first retirements fail. */
  identityFailures?: number;
} = {}) {
  // One address per account: the reset door meters requests per address across the suite.
  const EMAIL = `holder-${randomUUID()}@company.test`;
  const client = `10.0.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const userModule = usersOverMemory();
  const { id: userId } = await userModule.users.registerCredentialAccount({
    name: "Holder",
    email: EMAIL,
    password: OLD_PASSWORD,
    addressConfirmed,
  });
  userModule.signInMethods.addPasskey({ userId });
  const github = userModule.signInMethods.linkProvider({ userId, provider: "github" });
  if (factAppendsRefused) userModule.refuseFactAppends();

  const memory = MemoryAuthDatabase.create();
  memory.db.User.push({
    id: userId,
    name: "Holder",
    email: EMAIL,
    emailVerified: addressConfirmed,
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
    password: await hash(OLD_PASSWORD, 10),
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const strangersSession = seedLiveSession({ memory, userId });
  const sessions = browserSessionsOver({ memory });

  // Pass-throughs to the real operations, noting the order auth asks them in.
  const asked: string[] = [];
  const users = createApiFixture<Pick<UserApi, "adoptByPasswordReset" | "markEmailConfirmed">>({
    adoptByPasswordReset: async (input) => {
      asked.push("adoptByPasswordReset");
      if (fault === "adoption") throw new Error("the user store is unavailable");
      return userModule.users.adoptByPasswordReset(input);
    },
    markEmailConfirmed: async (input) => {
      asked.push("markEmailConfirmed");
      return userModule.users.markEmailConfirmed(input);
    },
  });
  let endings = 0;
  const auth = createApiFixture<Pick<AuthApi, "revokeAllBrowserSessions">>({
    revokeAllBrowserSessions: async (input) => {
      asked.push("revokeAllBrowserSessions");
      endings += 1;
      if (fault === "sessions") throw new Error("the session store is unavailable");
      if (fault === "second-ending" && endings === 2) throw new Error("the session store blinked");
      return sessions.revokeAllBrowserSessions(input);
    },
  });

  let identityCalls = 0;
  const retirements: RetireWaysInAfterAdoptionInput[] = [];
  const identity = {
    beforeUserDelete: async () => undefined,
    createAccountIdentifier: async () => ({ pinned: false as const }),
    beforeAccountDelete: async () => undefined,
    retireWaysInAfterAdoption: async (input: RetireWaysInAfterAdoptionInput) => {
      asked.push("retireWaysInAfterAdoption");
      retirements.push(input);
      identityCalls += 1;
      if (identityCalls <= identityFailures) throw new Error("identity's store is unavailable");
      return { retired, complete };
    },
    verifyProvedAddressAfterAdoption: async () => {
      asked.push("verifyProvedAddressAfterAdoption");
      if (identityConfirmsFirst) userModule.signInMethods.confirmAddressAsIdentity({ userId });
    },
  };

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
      identity,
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
          // Its own client address: the reset door meters requests per address and client.
          headers: {
            "content-type": "application/json",
            origin: BASE_URL,
            "x-forwarded-for": client,
          },
          body: JSON.stringify(body),
        }),
      );
    } catch (error) {
      return error;
    }
  };
  const completeReset = async (newPassword = NEW_PASSWORD) => {
    await post("/request-password-reset", { email: EMAIL });
    return post("/reset-password", { token: sent.at(-1)?.token, newPassword });
  };
  /** The account as each owner holds it: user's ways in, auth's sessions. */
  const standing = async () => ({
    confirmed: (await userModule.users.findById({ id: userId }))?.emailVerified,
    links: (await userModule.users.listLinkedAccounts({ userId }))
      .map((link) => link.provider)
      .toSorted(),
    passkeys: userModule.signInMethods.passkeyCount({ userId }),
    // The reset signs its person in afresh, so the stranger's own session is what must be gone.
    strangersSession: memory.db.Session.some((session) => session.id === strangersSession),
  });

  return {
    email: EMAIL,
    userId,
    githubAccountId: github.accountId,
    post,
    sent,
    asked,
    retirements,
    completeReset,
    standing,
    emailVerifiedFactKeys: () => userModule.signInMethods.emailVerifiedFactKeys({ userId }),
  };
}

describe("an account whose address is unconfirmed", () => {
  describe("when the person completes a reset from the link mailed to that address", () => {
    /** @scenario "Completing a mailed password reset confirms the address" */
    it("ends the live session, then drops the passkey and the GitHub link and confirms, keeping the password", async () => {
      const account = await holder();
      expect(await account.standing()).toEqual({
        confirmed: false,
        links: ["credential", "github"],
        passkeys: 1,
        strangersSession: true,
      });

      const reset = await account.completeReset();

      expect(reset).toMatchObject({ status: 200 });
      expect(await account.standing()).toEqual({
        confirmed: true,
        links: ["credential"],
        passkeys: 0,
        strangersSession: false,
      });
      expect(account.asked).toEqual([
        "revokeAllBrowserSessions",
        "adoptByPasswordReset",
        "retireWaysInAfterAdoption",
        "revokeAllBrowserSessions",
        "verifyProvedAddressAfterAdoption",
        "markEmailConfirmed",
      ]);
    });

    /** @scenario "A reset that adopts an account identity has taken on leaves identity serving only the new password" */
    it("asks identity after the adoption to retire every way in but the new password, then ends the sessions again", async () => {
      const account = await holder({ retired: 2 });

      const reset = await account.completeReset();

      expect({ status: (reset as Response).status, asked: account.asked }).toEqual({
        status: 200,
        asked: [
          "revokeAllBrowserSessions",
          "adoptByPasswordReset",
          "retireWaysInAfterAdoption",
          "revokeAllBrowserSessions",
          "verifyProvedAddressAfterAdoption",
          "markEmailConfirmed",
        ],
      });
      expect(account.retirements).toEqual([
        {
          userId: account.userId,
          keep: { kind: "password" },
          removedAccountIds: [account.githubAccountId],
        },
      ]);
    });
  });

  describe("when identity's projection confirms the address before user is asked to", () => {
    /** @scenario "A password reset whose address identity confirmed first still records the email verified fact" */
    it("confirms the address and records exactly one email verified fact", async () => {
      const account = await holder({ identityConfirmsFirst: true });

      const reset = await account.completeReset();

      expect({
        status: (reset as Response).status,
        confirmed: (await account.standing()).confirmed,
        facts: await account.emailVerifiedFactKeys(),
      }).toEqual({
        status: 200,
        confirmed: true,
        facts: [`${account.userId}:email_verified`],
      });
    });
  });

  describe("when identity cannot retire the ways in the adoption removed", () => {
    /** @scenario "A proof whose ways in identity cannot retire leaves the account unconfirmed, and its retry finishes them" */
    it("fails the reset with the address unconfirmed, and the next reset adopts it again, asks identity again and confirms", async () => {
      const account = await holder({ retired: 1, identityFailures: 1 });

      const failed = await account.completeReset();
      const confirmedMeanwhile = (await account.standing()).confirmed;
      const retried = await account.completeReset("the-third-password-3");

      expect({
        failed: (failed as Response).status === 200,
        confirmedMeanwhile,
        retried: (retried as Response).status,
        asked: account.asked.slice(-5),
        retirements: account.retirements.length,
        after: (await account.standing()).confirmed,
      }).toEqual({
        failed: false,
        confirmedMeanwhile: false,
        retried: 200,
        asked: [
          "adoptByPasswordReset",
          "retireWaysInAfterAdoption",
          "revokeAllBrowserSessions",
          "verifyProvedAddressAfterAdoption",
          "markEmailConfirmed",
        ],
        retirements: 2,
        after: true,
      });
    });

    /** @scenario "A proof whose ways in identity cannot retire leaves the account unconfirmed, and its retry finishes them" */
    it("fails the reset with the address unconfirmed when identity leaves a way in live", async () => {
      const account = await holder({ complete: false });

      const reset = await account.completeReset();

      expect({
        succeeded: (reset as Response).status === 200,
        confirmed: (await account.standing()).confirmed,
        confirmedAsked: account.asked.includes("markEmailConfirmed"),
        verifyAsked: account.asked.includes("verifyProvedAddressAfterAdoption"),
      }).toEqual({ succeeded: false, confirmed: false, confirmedAsked: false, verifyAsked: false });
    });
  });

  describe("when ending the sessions after the adoption fails", () => {
    /** @scenario "A proof whose second session ending fails ends the sessions on its retry" */
    it("fails the reset unconfirmed, and the retry ends the sessions again after the adoption before it confirms", async () => {
      const account = await holder({ fault: "second-ending" });

      const failed = await account.completeReset();
      const confirmedMeanwhile = (await account.standing()).confirmed;
      const before = account.asked.length;
      const retried = await account.completeReset("the-third-password-3");

      expect({
        failed: (failed as Response).status === 200,
        confirmedMeanwhile,
        retried: (retried as Response).status,
        asked: account.asked.slice(before),
      }).toEqual({
        failed: false,
        confirmedMeanwhile: false,
        retried: 200,
        asked: [
          "revokeAllBrowserSessions",
          "adoptByPasswordReset",
          "retireWaysInAfterAdoption",
          "revokeAllBrowserSessions",
          "verifyProvedAddressAfterAdoption",
          "markEmailConfirmed",
        ],
      });
    });
  });

  describe("when ending its sessions fails", () => {
    /** @scenario "A password reset whose adoption or session ending fails confirms nothing" */
    it("fails the reset before asking user anything, so nothing is confirmed or dropped", async () => {
      const account = await holder({ fault: "sessions" });

      const reset = await account.completeReset();

      expect(reset).not.toMatchObject({ status: 200 });
      expect(account.asked).toEqual(["revokeAllBrowserSessions"]);
      expect(await account.standing()).toMatchObject({ confirmed: false, passkeys: 1 });
    });
  });

  describe("when the adoption fails", () => {
    /** @scenario "A password reset whose adoption or session ending fails confirms nothing" */
    it("fails the reset with the address unconfirmed, the live session already ended", async () => {
      const account = await holder({ fault: "adoption" });

      const reset = await account.completeReset();

      expect(reset).not.toMatchObject({ status: 200 });
      expect(await account.standing()).toMatchObject({ confirmed: false, strangersSession: false });
    });
  });

  describe("when a reset is requested and its link is never opened", () => {
    /** @scenario "A password reset that is requested but never completed leaves the address unconfirmed" */
    it("asks nothing of user or the sessions, so nothing is confirmed, dropped or ended", async () => {
      const account = await holder();

      const requested = await account.post("/request-password-reset", { email: account.email });

      expect(requested).toMatchObject({ status: 200 });
      expect(account.sent).toHaveLength(1);
      expect(account.asked).toEqual([]);
      expect(await account.standing()).toEqual({
        confirmed: false,
        links: ["credential", "github"],
        passkeys: 1,
        strangersSession: true,
      });
    });
  });

  describe("when a reset link that was already spent is opened again", () => {
    it("refuses the second spend and asks nothing more", async () => {
      const account = await holder();
      await account.completeReset();
      const token = account.sent.at(-1)?.token;
      const asked = account.asked.length;

      const again = await account.post("/reset-password", { token, newPassword: OLD_PASSWORD });

      expect(again).not.toMatchObject({ status: 200 });
      expect(account.asked).toHaveLength(asked);
    });
  });
});

describe("an account whose address is already confirmed", () => {
  describe("when the person completes a reset", () => {
    /** @scenario "A completed password reset of a confirmed account keeps every way in" */
    it("ends its sessions and keeps the passkey and the GitHub link, asking identity nothing, as user answers already_confirmed", async () => {
      const account = await holder({ addressConfirmed: true });

      const reset = await account.completeReset();

      expect(reset).toMatchObject({ status: 200 });
      expect(await account.standing()).toEqual({
        confirmed: true,
        links: ["credential", "github"],
        passkeys: 1,
        strangersSession: false,
      });
      expect(account.asked).toEqual([
        "revokeAllBrowserSessions",
        "adoptByPasswordReset",
        "markEmailConfirmed",
      ]);
    });

    /** @scenario "A password reset of an account already confirmed records the email verified fact" */
    it("succeeds and records exactly one email verified fact", async () => {
      const account = await holder({ addressConfirmed: true });

      const reset = await account.completeReset();

      expect({
        status: (reset as Response).status,
        facts: await account.emailVerifiedFactKeys(),
      }).toEqual({ status: 200, facts: [`${account.userId}:email_verified`] });
    });
  });

  describe("when the person completes a reset and user cannot append the email verified fact", () => {
    /** @scenario "A password reset of a confirmed account succeeds when its email verified restate fails" */
    it("succeeds with the address still confirmed and no fact recorded", async () => {
      const account = await holder({ addressConfirmed: true, factAppendsRefused: true });

      const reset = await account.completeReset();

      expect({
        status: (reset as Response).status,
        confirmed: (await account.standing()).confirmed,
        facts: await account.emailVerifiedFactKeys(),
      }).toEqual({ status: 200, confirmed: true, facts: [] });
    });
  });
});
