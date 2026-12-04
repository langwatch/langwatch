/**
 * @vitest-environment node
 * A single sign-on that vouches for the address, over the memory twins: on an unconfirmed account
 * the password and passkeys set before the proof go, its federated links stay (ADR-219 decision 6).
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
const CONNECTION = "local_ssoc_acme";

/** An account made on the owner's address with a password and a passkey, then linked by SSO. */
async function preRegisteredAccount({ emailVerified }: { emailVerified: boolean }) {
  const database = MemoryUserDatabase.create({
    processStore: InMemoryProcessStore.createForTesting(),
  });
  const users = MemoryUserRepository.create({ database });
  const credentials = MemoryUserCredentialRepository.create({ database });
  const { id } = await users.createCredentialUser({
    name: "Owner",
    email: EMAIL,
    passwordHash: "set-before-the-proof",
    issuer: "credential",
    emailVerified,
  });
  await users.setLastLoginAt({ id, lastLoginAt: fromDate(new Date(1)) });
  database.writePasskey({ id: "passkey-before-the-proof", userId: id });
  database.writeAccount({
    id: "account-sso",
    userId: id,
    type: "oauth",
    provider: CONNECTION,
    issuer: CONNECTION,
    providerAccountId: "owner-at-the-idp",
    password: null,
  });
  const service = UserEmailConfirmationService.create({ repository: users });
  const standing = async () => ({
    confirmed: (await users.findById(id))?.emailVerified,
    methods: (await credentials.findLinkedAccounts({ userId: id }))
      .map((account) => account.provider)
      .toSorted(),
    passkey: (await users.findPasskeyNudgeStatus(id)).hasPasskey,
  });

  return { id, service, standing };
}

describe("given an unconfirmed account holding a password, a passkey and a single sign-on link", () => {
  describe("when the single sign-on adopts it", () => {
    /** @scenario "A single sign-on adopts an unconfirmed account, keeping only its federated links" */
    it("confirms it, drops the password and the passkey, and keeps the link", async () => {
      const { id, service, standing } = await preRegisteredAccount({ emailVerified: false });

      await expect(service.adoptByFederatedSignIn({ userId: id, email: EMAIL })).resolves.toBe(
        "confirmed",
      );

      expect(await standing()).toEqual({ confirmed: true, methods: [CONNECTION], passkey: false });
    });
  });

  describe("when the account holds another address now", () => {
    /** @scenario "A single sign-on leaves a confirmed account's sign-in methods alone" */
    it("answers not_held and changes nothing", async () => {
      const { id, service, standing } = await preRegisteredAccount({ emailVerified: false });

      await expect(
        service.adoptByFederatedSignIn({ userId: id, email: "someone-else@acme.com" }),
      ).resolves.toBe("not_held");

      expect(await standing()).toEqual({
        confirmed: false,
        methods: ["credential", CONNECTION],
        passkey: true,
      });
    });
  });
});

describe("given a confirmed account holding a password, a passkey and a single sign-on link", () => {
  describe("when the single sign-on asks to adopt it", () => {
    /** @scenario "A single sign-on leaves a confirmed account's sign-in methods alone" */
    it("answers already_confirmed and keeps every sign-in method and the passkey", async () => {
      const { id, service, standing } = await preRegisteredAccount({ emailVerified: true });

      await expect(service.adoptByFederatedSignIn({ userId: id, email: EMAIL })).resolves.toBe(
        "already_confirmed",
      );

      expect(await standing()).toEqual({
        confirmed: true,
        methods: ["credential", CONNECTION],
        passkey: true,
      });
    });
  });
});
