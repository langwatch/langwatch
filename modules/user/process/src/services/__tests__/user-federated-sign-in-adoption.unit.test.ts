/**
 * @vitest-environment node
 * A single sign-on that vouches for the address, over the memory twins: on an unconfirmed account
 * every way in set before the proof goes but the link that vouched (ADR-220 decision 6).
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
const VOUCHED_BY = { provider: CONNECTION, providerAccountId: "owner-at-the-idp" };

/**
 * An account made on the owner's address with a password, a passkey, a social link, a second
 * subject on the same connection and an authenticator app, then linked by the owner's SSO.
 */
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
  const link = (row: { id: string; provider: string; providerAccountId: string }) =>
    database.writeAccount({
      ...row,
      userId: id,
      type: "oauth",
      issuer: row.provider,
      password: null,
    });
  link({ id: "account-github", provider: "github", providerAccountId: "stranger-on-github" });
  link({ id: "account-other-subject", provider: CONNECTION, providerAccountId: "stranger" });
  link({ id: "account-sso", ...VOUCHED_BY });
  const [row] = database.usersById([id]);
  if (row) {
    database.writeUser({
      ...row,
      twoFactorEnabled: true,
      signupConfirmationPending: !emailVerified,
    });
  }
  database.writeTwoFactor({ id: "totp-before-the-proof", userId: id });
  const service = UserEmailConfirmationService.create({ repository: users });
  const standing = async () => ({
    confirmed: (await users.findById(id))?.emailVerified,
    signUpWaiting: database.usersById([id])[0]?.signupConfirmationPending,
    links: (await credentials.findLinkedAccounts({ userId: id }))
      .map((account) => `${account.provider}:${account.providerAccountId}`)
      .toSorted(),
    passkey: (await users.findPasskeyNudgeStatus(id)).hasPasskey,
    twoStep: (await users.findPasskeyNudgeStatus(id)).twoStepEnabled,
    authenticatorApps: database.twoFactorCount(id),
  });

  return { id, service, standing };
}

describe("given an unconfirmed account holding a password, a passkey, other links and an authenticator app", () => {
  describe("when the single sign-on adopts it", () => {
    /** @scenario "A single sign-on adopts an unconfirmed account, keeping only the link that vouched" */
    /** @scenario "Adopting an account by a proof removes the two-step verification enrolled before it" */
    /** @scenario "Confirming an address by any proof ends the sign-up's wait for its mailed link" */
    it("keeps only the vouching link, dropping every other way in and the authenticator app, and leaves the address unconfirmed", async () => {
      const { id, service, standing } = await preRegisteredAccount({ emailVerified: false });

      await expect(
        service.adoptByFederatedSignIn({
          userId: id,
          email: EMAIL,
          vouchedBy: VOUCHED_BY,
          vouchingLinkWritten: false,
        }),
      ).resolves.toEqual({
        outcome: "adopted",
        droppedWaysIn: 5,
        removedAccountIds: expect.any(Array),
      });
      const afterAdoption = await standing();
      await service.markEmailConfirmed({ userId: id, email: EMAIL });

      expect({ confirmedByAdoption: afterAdoption.confirmed, ...(await standing()) }).toEqual({
        confirmedByAdoption: false,
        confirmed: true,
        signUpWaiting: false,
        links: [`${CONNECTION}:owner-at-the-idp`],
        passkey: false,
        twoStep: false,
        authenticatorApps: 0,
      });
    });
  });

  describe("when the account holds another address now", () => {
    /** @scenario "A single sign-on leaves a confirmed account's sign-in methods alone" */
    it("answers not_held and changes nothing", async () => {
      const { id, service, standing } = await preRegisteredAccount({ emailVerified: false });
      const before = await standing();

      await expect(
        service.adoptByFederatedSignIn({
          userId: id,
          email: "someone-else@acme.com",
          vouchedBy: VOUCHED_BY,
          vouchingLinkWritten: false,
        }),
      ).resolves.toEqual({ outcome: "not_held", droppedWaysIn: 0, removedAccountIds: [] });

      expect(await standing()).toEqual(before);
      expect(before.links).toHaveLength(4);
    });
  });
});

describe("given a confirmed account holding a password, a passkey, other links and an authenticator app", () => {
  describe("when the single sign-on asks to adopt it", () => {
    /** @scenario "A single sign-on leaves a confirmed account's sign-in methods alone" */
    it("answers already_confirmed and keeps every way in and the authenticator app", async () => {
      const { id, service, standing } = await preRegisteredAccount({ emailVerified: true });
      const before = await standing();

      await expect(
        service.adoptByFederatedSignIn({
          userId: id,
          email: EMAIL,
          vouchedBy: VOUCHED_BY,
          vouchingLinkWritten: false,
        }),
      ).resolves.toEqual({ outcome: "already_confirmed", droppedWaysIn: 0, removedAccountIds: [] });

      expect(await standing()).toEqual(before);
      expect(before).toMatchObject({ passkey: true, twoStep: true, authenticatorApps: 1 });
    });
  });
});

describe("given accounts a single sign-on vouches for", () => {
  describe("when the sign-on asks what adopting each would remove", () => {
    /** @scenario "Before a single sign-on adopts an account it learns what the adoption would remove" */
    it("counts every way in but the vouching link and the authenticator app, and changes nothing", async () => {
      const unconfirmed = await preRegisteredAccount({ emailVerified: false });
      const confirmed = await preRegisteredAccount({ emailVerified: true });
      const before = await unconfirmed.standing();
      const count = ({ id, service }: typeof unconfirmed, email = EMAIL) =>
        service.countFederatedAdoptionDrops({
          userId: id,
          email,
          vouchedBy: VOUCHED_BY,
          vouchingLinkWritten: false,
        });

      expect({
        unconfirmed: await count(unconfirmed),
        confirmed: await count(confirmed),
        moved: await count(unconfirmed, "someone-else@acme.com"),
      }).toEqual({ unconfirmed: 5, confirmed: 0, moved: 0 });
      expect(await unconfirmed.standing()).toEqual(before);
    });
  });
});

describe("given an unconfirmed account holding only the vouching link and an authenticator app", () => {
  describe("when the sign-on asks what adopting it would remove, then adopts it", () => {
    /** @scenario "An adoption by a proof reports every way in and two-step enrolment it removed" */
    it("reports the authenticator app it removed, as many as the question counted", async () => {
      const database = MemoryUserDatabase.create({
        processStore: InMemoryProcessStore.createForTesting(),
      });
      const users = MemoryUserRepository.create({ database });
      const { id } = await users.create({ name: "Owner", email: EMAIL });
      database.writeAccount({
        id: "account-sso",
        userId: id,
        type: "oauth",
        issuer: CONNECTION,
        password: null,
        ...VOUCHED_BY,
      });
      database.writeTwoFactor({ id: "totp-before-the-proof", userId: id });
      const service = UserEmailConfirmationService.create({ repository: users });
      const proof = { userId: id, email: EMAIL, vouchedBy: VOUCHED_BY, vouchingLinkWritten: true };

      const counted = await service.countFederatedAdoptionDrops(proof);
      const adoption = await service.adoptByFederatedSignIn(proof);

      expect({ counted, adoption, authenticatorApps: database.twoFactorCount(id) }).toEqual({
        counted: 1,
        adoption: { outcome: "adopted", droppedWaysIn: 1, removedAccountIds: expect.any(Array) },
        authenticatorApps: 0,
      });
    });
  });
});

describe("given two single sign-on arrivals for one unconfirmed account, each through its own link", () => {
  describe("when the first adopts it and the second, whose link the first removed, asks next", () => {
    /** @scenario "A competing arrival whose vouching link another adoption removed deletes nothing" */
    it("refuses the second with link_gone, so the first arrival's link stays", async () => {
      const { id, service, standing } = await preRegisteredAccount({ emailVerified: false });
      const other = { provider: CONNECTION, providerAccountId: "stranger" };

      const first = await service.adoptByFederatedSignIn({
        userId: id,
        email: EMAIL,
        vouchedBy: VOUCHED_BY,
        vouchingLinkWritten: true,
      });
      const second = await service.adoptByFederatedSignIn({
        userId: id,
        email: EMAIL,
        vouchedBy: other,
        vouchingLinkWritten: true,
      });

      expect({
        first: first.outcome,
        second,
        links: (await standing()).links,
      }).toEqual({
        first: "adopted",
        second: { outcome: "link_gone", droppedWaysIn: 0, removedAccountIds: [] },
        links: [`${CONNECTION}:owner-at-the-idp`],
      });
    });

    /** @scenario "A competing arrival whose vouching link another adoption removed deletes nothing" */
    it("refuses an arrival through a removed link on a confirmed account too", async () => {
      const { id, service } = await preRegisteredAccount({ emailVerified: true });

      const adoption = await service.adoptByFederatedSignIn({
        userId: id,
        email: EMAIL,
        vouchedBy: { provider: CONNECTION, providerAccountId: "removed-link" },
        vouchingLinkWritten: true,
      });

      expect(adoption).toEqual({ outcome: "link_gone", droppedWaysIn: 0, removedAccountIds: [] });
    });

    it("still adopts before the link is written when the sign-in says it is not written yet", async () => {
      const { id, service } = await preRegisteredAccount({ emailVerified: false });

      const adoption = await service.adoptByFederatedSignIn({
        userId: id,
        email: EMAIL,
        vouchedBy: { provider: CONNECTION, providerAccountId: "not-written-yet" },
        vouchingLinkWritten: false,
      });

      expect(adoption.outcome).toBe("adopted");
    });
  });
});
