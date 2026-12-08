/**
 * @vitest-environment node
 * A completed password reset over the memory twins: on an unconfirmed account every sign-in
 * method set before the proof goes but the password the reset set; the caller confirms last
 * (ADR-220 decision 6, v13).
 * @see modules/user/specs/user.feature
 */
import { InMemoryProcessStore } from "@langwatch/eventing";
import { fromDate } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryUserCredentialRepository } from "../../repositories/memory/memory.user-signin-credential.repository.ts";
import { MemoryUserDatabase } from "../../repositories/memory/memory.user.database.ts";
import { MemoryUserRepository } from "../../repositories/memory/memory.user.repository.ts";
import { UserEmailConfirmationService } from "../user-email-confirmation.service.ts";

const EMAIL = "owner@acme.com";

/** An account a stranger made on the owner's address, signed into, given a way back in and TOTP. */
async function preRegisteredAccount({ emailVerified }: { emailVerified: boolean }) {
  const database = MemoryUserDatabase.create({
    processStore: InMemoryProcessStore.createForTesting(),
  });
  const users = MemoryUserRepository.create({ database });
  const credentials = MemoryUserCredentialRepository.create({ database });
  const { id } = await users.createCredentialUser({
    name: "Owner",
    email: EMAIL,
    passwordHash: "set-by-the-reset",
    issuer: "credential",
    emailVerified,
  });
  await users.setLastLoginAt({ id, lastLoginAt: fromDate(new Date(1)) });
  database.writeAccount({
    id: "account-github",
    userId: id,
    type: "oauth",
    provider: "github",
    issuer: "https://github.com",
    providerAccountId: "stranger-on-github",
    password: null,
  });
  database.writePasskey({ id: "passkey-stranger", userId: id });
  const [row] = database.usersById([id]);
  if (row) {
    database.writeUser({
      ...row,
      twoFactorEnabled: true,
      signupConfirmationPending: !emailVerified,
    });
  }
  database.writeTwoFactor({ id: "totp-stranger", userId: id });
  const service = UserEmailConfirmationService.create({ repository: users });
  const methods = async () =>
    (await credentials.findLinkedAccounts({ userId: id })).map((account) => account.provider);

  return { id, users, database, service, methods };
}

describe("given an unconfirmed account holding a password, a social sign-in and a passkey", () => {
  describe("when a completed password reset adopts it", () => {
    /** @scenario "Completing a mailed password reset confirms the address" */
    /** @scenario "A completed password reset adopts an unconfirmed account, keeping only the password it set" */
    /** @scenario "Adopting an account by a proof removes the two-step verification enrolled before it" */
    /** @scenario "Confirming an address by any proof ends the sign-up's wait for its mailed link" */
    it("drops the social sign-in, the passkey and the authenticator app, keeps the password, and leaves the address for the caller to confirm last", async () => {
      const { id, users, database, service, methods } = await preRegisteredAccount({
        emailVerified: false,
      });

      await expect(service.adoptByPasswordReset({ userId: id, email: EMAIL })).resolves.toEqual({
        outcome: "adopted",
        droppedWaysIn: 3,
        removedAccountIds: ["account-github"],
      });
      const confirmedByAdoption = (await users.findById(id))?.emailVerified;
      const confirmation = await service.markEmailConfirmed({ userId: id, email: EMAIL });

      expect({
        confirmedByAdoption,
        confirmation,
        confirmed: (await users.findById(id))?.emailVerified,
        signUpWaiting: database.usersById([id])[0]?.signupConfirmationPending,
        methods: await methods(),
        passkey: (await users.findPasskeyNudgeStatus(id)).hasPasskey,
        twoStep: (await users.findPasskeyNudgeStatus(id)).twoStepEnabled,
        authenticatorApps: database.twoFactorCount(id),
        password: await users.hasPassword(id),
      }).toEqual({
        confirmedByAdoption: false,
        confirmation: "confirmed",
        confirmed: true,
        signUpWaiting: false,
        methods: ["credential"],
        passkey: false,
        twoStep: false,
        authenticatorApps: 0,
        password: true,
      });
    });

    it("adopts it again while it stays unconfirmed, removing a row re-created since", async () => {
      const { id, database, service, methods } = await preRegisteredAccount({
        emailVerified: false,
      });
      await service.adoptByPasswordReset({ userId: id, email: EMAIL });
      // Identity's fold re-creates the row of a way in it still serves.
      database.writeAccount({
        id: "account-github",
        userId: id,
        type: "oauth",
        provider: "github",
        issuer: "https://github.com",
        providerAccountId: "stranger-on-github",
        password: null,
      });

      await expect(service.adoptByPasswordReset({ userId: id, email: EMAIL })).resolves.toEqual({
        outcome: "adopted",
        droppedWaysIn: 1,
        removedAccountIds: ["account-github"],
      });
      expect(await methods()).toEqual(["credential"]);
    });
  });

  describe("when the account holds another address now", () => {
    it("answers not_held and changes nothing", async () => {
      const { id, users, service, methods } = await preRegisteredAccount({ emailVerified: false });

      await expect(
        service.adoptByPasswordReset({ userId: id, email: "someone-else@acme.com" }),
      ).resolves.toEqual({ outcome: "not_held", droppedWaysIn: 0, removedAccountIds: [] });

      expect({
        confirmed: (await users.findById(id))?.emailVerified,
        methods: (await methods()).toSorted(),
        passkey: (await users.findPasskeyNudgeStatus(id)).hasPasskey,
      }).toEqual({ confirmed: false, methods: ["credential", "github"], passkey: true });
    });
  });
});

describe("given a confirmed account holding a password, a social sign-in and a passkey", () => {
  describe("when a completed password reset adopts it", () => {
    /** @scenario "A completed password reset of a confirmed account keeps every way in" */
    /** @scenario "A completed password reset leaves a confirmed account's sign-in methods alone" */
    it("answers already_confirmed and keeps every sign-in method and the passkey", async () => {
      const { id, service, users, database, methods } = await preRegisteredAccount({
        emailVerified: true,
      });

      await expect(service.adoptByPasswordReset({ userId: id, email: EMAIL })).resolves.toEqual({
        outcome: "already_confirmed",
        droppedWaysIn: 0,
        removedAccountIds: [],
      });

      expect({
        methods: (await methods()).toSorted(),
        passkey: (await users.findPasskeyNudgeStatus(id)).hasPasskey,
        twoStep: (await users.findPasskeyNudgeStatus(id)).twoStepEnabled,
        authenticatorApps: database.twoFactorCount(id),
      }).toEqual({
        methods: ["credential", "github"],
        passkey: true,
        twoStep: true,
        authenticatorApps: 1,
      });
    });
  });
});
