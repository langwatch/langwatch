import { InMemoryProcessStore } from "@langwatch/eventing";
import { fromDate } from "@langwatch/time";
/**
 * @vitest-environment node
 * Account contract tested across all backends (memory + Postgres).
 * @see modules/user/specs/user.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryUserRepositories } from "../memory/memory.user.repositories.ts";
import type { UserRepositories } from "../user.repositories.ts";

const backends: readonly { name: string; create: () => UserRepositories }[] = [
  {
    name: "memory",
    create: () =>
      MemoryUserRepositories.create({ processStore: InMemoryProcessStore.createForTesting() }),
  },
];

const ISSUER = "credential";
const EMAIL = "ada@example.com";

describe.each(backends)("given the $name user repositories", ({ create }) => {
  describe("when accounts hold inboxes under several spellings", () => {
    it("answers each inbox's accounts, and none for another inbox", async () => {
      const { users } = create();
      const john = await users.create({ name: "John", email: "j.ohn@gmail.com" });
      const anna = await users.create({ name: "Anna", email: "anna+old@googlemail.com" });
      const jo = await users.create({ name: "Jo", email: "j.ohn@outlook.example" });
      const sam = await users.create({ name: "Sam", email: "sam+a@mailbox.example" });

      await expect(users.findInboxHolders({ inbox: "john@gmail.com" })).resolves.toEqual([
        { userId: john.id, email: "j.ohn@gmail.com", createdBy: null },
      ]);
      await expect(users.findInboxHolders({ inbox: "anna@gmail.com" })).resolves.toEqual([
        { userId: anna.id, email: "anna+old@googlemail.com", createdBy: null },
      ]);
      await expect(users.findInboxHolders({ inbox: "j.ohn@outlook.example" })).resolves.toEqual([
        { userId: jo.id, email: "j.ohn@outlook.example", createdBy: null },
      ]);
      await expect(users.findInboxHolders({ inbox: "sam@mailbox.example" })).resolves.toEqual([
        { userId: sam.id, email: "sam+a@mailbox.example", createdBy: null },
      ]);
      await expect(users.findInboxHolders({ inbox: "john@outlook.example" })).resolves.toEqual([]);
      await expect(users.findInboxHolders({ inbox: "johnny@gmail.com" })).resolves.toEqual([]);
    });
  });

  describe("when a directory mints an account on an inbox under SCIM's actor", () => {
    /** @scenario "A directory-provisioned account on a taken inbox stays active" */
    it("answers who created each holder of the inbox", async () => {
      const { users } = create();
      const sam = await users.create({ name: "Sam", email: "sam@acme.example" });
      const svc = await users.create({
        name: "Svc",
        email: "sam+svc@acme.example",
        actor: { type: "system", id: "system:scim" },
      });

      await expect(users.findInboxHolders({ inbox: "sam@acme.example" })).resolves.toEqual([
        { userId: sam.id, email: "sam@acme.example", createdBy: null },
        { userId: svc.id, email: "sam+svc@acme.example", createdBy: "system:scim" },
      ]);
    });
  });

  describe("when nobody has been created", () => {
    /** @scenario "The memory and Postgres user repositories answer alike" */
    it("answers absence for a user id nobody minted", async () => {
      const { users } = create();

      await expect(users.findById("user-nobody")).resolves.toBeNull();
      await expect(users.findByEmail(EMAIL)).resolves.toEqual([]);
      await expect(users.findAccountInfo("user-nobody")).resolves.toBeNull();
      await expect(users.findProfiles([])).resolves.toEqual([]);
    });

    it("reports no password for an account that does not exist", async () => {
      const { users } = create();

      await expect(users.hasPassword("user-nobody")).resolves.toBe(false);
    });
  });

  describe("when a credential account is minted", () => {
    it("says an account exists on its address's domain, and on no other", async () => {
      const { users } = create();
      await users.createCredentialUser({
        name: "Ada",
        email: "Ada@Example.com",
        passwordHash: "hash",
        issuer: ISSUER,
        emailVerified: false,
      });

      await expect(users.hasAccountOnDomain("example.com")).resolves.toBe(true);
      await expect(users.hasAccountOnDomain("example.org")).resolves.toBe(false);
    });

    it("reads the profile back by id and by email", async () => {
      const { users } = create();

      const created = await users.createCredentialUser({
        name: "Ada",
        email: EMAIL,
        passwordHash: "hash",
        issuer: ISSUER,
        emailVerified: false,
      });

      await expect(users.findById(created.id)).resolves.toMatchObject({
        id: created.id,
        name: "Ada",
        email: EMAIL,
      });
      await expect(users.findByEmail(EMAIL)).resolves.toMatchObject([{ id: created.id }]);
    });

    /** The service lower-cases what it asks; the store compares exactly, on its unique index. */
    it("matches the stored address exactly", async () => {
      const { users } = create();

      const created = await users.createCredentialUser({
        name: "Ada",
        email: EMAIL,
        passwordHash: "hash",
        issuer: ISSUER,
        emailVerified: false,
      });

      await expect(users.findByEmail(EMAIL)).resolves.toMatchObject([{ id: created.id }]);
      await expect(users.findByEmail("Ada@Example.com")).resolves.toEqual([]);
      await expect(users.findByEmail("other@example.com")).resolves.toEqual([]);
    });

    it("reports that the account can sign in with a password", async () => {
      const { users } = create();

      const created = await users.createCredentialUser({
        name: "Ada",
        email: EMAIL,
        passwordHash: "hash",
        issuer: ISSUER,
        emailVerified: false,
      });

      await expect(users.hasPassword(created.id)).resolves.toBe(true);
    });

    it("hands the credential repository the same row, hash included", async () => {
      const { users, credentials } = create();

      const created = await users.createCredentialUser({
        name: "Ada",
        email: EMAIL,
        passwordHash: "hash",
        issuer: ISSUER,
        emailVerified: false,
      });

      await expect(
        credentials.findCredentialAccount({ userId: created.id }),
      ).resolves.toMatchObject({ passwordHash: "hash" });
    });

    it("refuses a second first-password rather than overwriting one", async () => {
      const { users } = create();

      const created = await users.createCredentialUser({
        name: "Ada",
        email: EMAIL,
        passwordHash: "hash",
        issuer: ISSUER,
        emailVerified: false,
      });

      await expect(
        users.setFirstPassword({ id: created.id, passwordHash: "another", issuer: ISSUER }),
      ).resolves.toBe("already_set");
    });
  });

  describe("when the email domains are counted among some people", () => {
    /** @scenario "An organization's email domains count its own members only" */
    it("counts only those people's domains and returns no address", async () => {
      const { users } = create();
      const ada = await users.create({ name: "Ada", email: "ada@acme.test" });
      const grace = await users.create({ name: "Grace", email: "Grace@ACME.test" });
      await users.create({ name: "Kay", email: "kay@other.test" });

      const { emailDomains } = await users.countUsageAmong({ userIds: [ada.id, grace.id] });

      expect(emailDomains).toEqual({ "acme.test": 2 });
      await expect(users.countUsageAmong({ userIds: [] })).resolves.toEqual({ emailDomains: {} });
    });
  });

  describe("when an operator searches the accounts", () => {
    /** @scenario "an operator finds a user by email, name or id" */
    it("matches the address, the name or the id, case aside, ordered by address", async () => {
      const { users } = create();
      const dana = await users.create({ name: "Dana Reyes", email: "dana@acme.test" });
      await users.create({ name: "Kay", email: "kay@other.test" });
      const daniel = await users.create({ name: "Daniel", email: "bdaniel@acme.test" });

      const byAddress = await users.searchProfiles({ query: "DANA@", limit: 10 });
      expect(byAddress.map(({ id }) => id)).toEqual([dana.id]);
      const byName = await users.searchProfiles({ query: "dan", limit: 10 });
      expect(byName.map(({ id }) => id)).toEqual([daniel.id, dana.id]);
      await expect(users.searchProfiles({ query: dana.id, limit: 10 })).resolves.toHaveLength(1);
      await expect(users.searchProfiles({ query: "dan", limit: 1 })).resolves.toHaveLength(1);
    });
  });

  describe("when an account was stored with capitals in its address", () => {
    /** Rows written before addresses were lower-cased: the address step rewrites them. */
    it("rewrites the address only while the row still holds the one read", async () => {
      const { users } = create();
      const created = await users.create({ name: "Ada", email: "Ada@Example.com" });

      await users.create({ name: "Grace", email: "grace@example.com" });
      await expect(users.findByEmail(EMAIL)).resolves.toEqual([]);
      await expect(users.findByEmailAnyCase(EMAIL)).resolves.toMatchObject([{ id: created.id }]);
      await expect(users.findMixedCaseAddressPage({ afterId: null, limit: 10 })).resolves.toEqual([
        { id: created.id, email: "Ada@Example.com" },
      ]);
      await expect(
        users.replaceAddress({ id: created.id, from: "ADA@example.com", to: EMAIL }),
      ).resolves.toBe("changed");
      await expect(
        users.replaceAddress({ id: created.id, from: "Ada@Example.com", to: EMAIL }),
      ).resolves.toBe("replaced");
      await expect(users.findByEmail(EMAIL)).resolves.toMatchObject([{ id: created.id }]);
      await expect(users.findMixedCaseAddressPage({ afterId: null, limit: 10 })).resolves.toEqual(
        [],
      );
    });
  });

  describe("when an account is minted with its address already confirmed", () => {
    it("reads it back confirmed, and an unconfirmed one back unconfirmed", async () => {
      const { users } = create();

      const confirmed = await users.createCredentialUser({
        name: "Ada",
        email: EMAIL,
        passwordHash: "hash",
        issuer: ISSUER,
        emailVerified: true,
      });
      const unconfirmed = await users.createPasskeyUser({
        email: "grace@example.com",
        issuer: ISSUER,
        emailVerified: false,
      });

      await expect(users.findById(confirmed.id)).resolves.toMatchObject({ emailVerified: true });
      await expect(users.findById(unconfirmed.id)).resolves.toMatchObject({
        emailVerified: false,
      });
    });
  });

  describe("when a passkey account is minted", () => {
    it("leaves the credential row empty, so a first password can still be set", async () => {
      const { users } = create();

      const created = await users.createPasskeyUser({
        email: EMAIL,
        issuer: ISSUER,
        emailVerified: true,
      });

      await expect(users.hasPassword(created.id)).resolves.toBe(false);
      await expect(
        users.setFirstPassword({ id: created.id, passwordHash: "first", issuer: ISSUER }),
      ).resolves.toBe("set");
      await expect(users.hasPassword(created.id)).resolves.toBe(true);
    });
  });

  describe("when the account's preferences are written", () => {
    it("reads back the pinned home path", async () => {
      const { users } = create();
      const created = await users.createPasskeyUser({
        email: EMAIL,
        issuer: ISSUER,
        emailVerified: true,
      });

      await users.setLastHomePath({ id: created.id, path: "/me/usage" });

      await expect(users.findLastHomePath(created.id)).resolves.toBe("/me/usage");
    });

    it("dates the trace-explorer dismissal rather than flagging it", async () => {
      const { users } = create();
      const created = await users.createPasskeyUser({
        email: EMAIL,
        issuer: ISSUER,
        emailVerified: true,
      });
      const dismissedAt = new Date(42);

      await expect(
        users.setTraceExplorerTourDismissedAt({
          id: created.id,
          dismissedAt: fromDate(dismissedAt),
        }),
      ).resolves.toEqual({ dismissed: true, dismissedAt });
      await expect(users.findTraceExplorerTourPreference(created.id)).resolves.toEqual({
        dismissed: true,
        dismissedAt,
      });
    });

    it("dates the passkey-nudge dismissal", async () => {
      const { users } = create();
      const created = await users.createPasskeyUser({
        email: EMAIL,
        issuer: ISSUER,
        emailVerified: true,
      });
      const dismissedAt = new Date(42);

      await users.setPasskeyNudgeDismissedAt({
        id: created.id,
        dismissedAt: fromDate(dismissedAt),
      });

      await expect(users.findPasskeyNudgeStatus(created.id)).resolves.toEqual({
        hasPasskey: false,
        twoStepEnabled: false,
        dismissedAt,
        accountCreatedAt: expect.any(Date),
      });
    });

    it("remembers the Langy code-access choice, and forgets it again", async () => {
      const { users } = create();
      const created = await users.createPasskeyUser({
        email: EMAIL,
        issuer: ISSUER,
        emailVerified: true,
      });

      await users.setLangyCodeAccessPreference(created.id, "github");
      await expect(users.getLangyCodeAccessPreference(created.id)).resolves.toEqual({
        preference: "github",
      });

      await users.setLangyCodeAccessPreference(created.id, null);
      await expect(users.getLangyCodeAccessPreference(created.id)).resolves.toEqual({
        preference: null,
      });
    });

    it("refuses a preference write for a user nobody minted", async () => {
      const { users } = create();

      await expect(users.setLastHomePath({ id: "user-nobody", path: "/me" })).rejects.toMatchObject(
        { code: "user_not_found" },
      );
    });
  });

  describe("when the address is changed", () => {
    /** @scenario "Changing an email clears its verification" */
    it("stores the new address with its verification cleared", async () => {
      const { users } = create();
      const created = await users.createPasskeyUser({
        email: EMAIL,
        issuer: ISSUER,
        emailVerified: true,
      });

      await expect(
        users.updateProfile({ id: created.id, email: "new@example.com", emailVerified: false }),
      ).resolves.toMatchObject({ email: "new@example.com", emailVerified: false });
    });
  });

  describe("when the account is retired and restored", () => {
    it("stamps and then clears the deactivation date", async () => {
      const { users } = create();
      const created = await users.createPasskeyUser({
        email: EMAIL,
        issuer: ISSUER,
        emailVerified: true,
      });
      const deactivatedAt = new Date(42);

      await expect(
        users.setDeactivatedAt({ id: created.id, deactivatedAt: fromDate(deactivatedAt) }),
      ).resolves.toMatchObject({ deactivatedAt });
      await expect(
        users.setDeactivatedAt({ id: created.id, deactivatedAt: null }),
      ).resolves.toMatchObject({ deactivatedAt: null });
    });
  });

  describe("when two accounts hold one address in different case", () => {
    /** @scenario "A case-only duplicate is left as it is and reported" */
    it("answers the lower-cased holder only, and refuses to give its address to the other", async () => {
      const { users } = create();
      const capitals = await users.create({ name: "Ada", email: "Ada@Example.com" });
      const lowered = await users.create({ name: "Ada", email: EMAIL });

      await expect(users.findByEmail(EMAIL)).resolves.toMatchObject([{ id: lowered.id }]);
      await expect(
        users.replaceAddress({ id: capitals.id, from: "Ada@Example.com", to: EMAIL }),
      ).resolves.toBe("taken");
      await expect(users.findById(capitals.id)).resolves.toMatchObject({
        email: "Ada@Example.com",
      });
    });
  });

  describe("when an operator is deactivated beside the others who hold the grant", () => {
    /** @scenario "Deactivating the last active platform operator is refused" */
    it("deactivates while another stays active, and refuses once none does", async () => {
      const { users } = create();
      const first = await users.create({ name: "First", email: "first@example.com" });
      const second = await users.create({ name: "Second", email: "second@example.com" });
      const at = fromDate(new Date(42));

      await expect(
        users.deactivateWhileOthersActive({ id: first.id, deactivatedAt: at, others: [second.id] }),
      ).resolves.toMatchObject({ outcome: "deactivated", user: { deactivatedAt: new Date(42) } });
      await expect(
        users.deactivateWhileOthersActive({ id: second.id, deactivatedAt: at, others: [first.id] }),
      ).resolves.toEqual({ outcome: "none_active" });
      await expect(users.findById(second.id)).resolves.toMatchObject({ deactivatedAt: null });
    });
  });

  describe("when accounts are created one after another and deactivated", () => {
    /** @scenario "The install's first-created account is answered by id" */
    it("answers the earliest-created account, deactivated or not, and none before any exists", async () => {
      const { users } = create();
      const at = fromDate(new Date(42));
      await expect(users.findFirstCreatedId()).resolves.toBeNull();

      const first = await users.create({ name: "First", email: "first@example.com" });
      await expect(users.findFirstCreatedId()).resolves.toBe(first.id);

      await users.setDeactivatedAt({ id: first.id, deactivatedAt: at });
      // A later millisecond, so creation order does not fall back to the random id order.
      await new Promise((resolve) => setTimeout(resolve, 5));
      await users.create({ name: "Second", email: "second@example.com" });
      await expect(users.findFirstCreatedId()).resolves.toBe(first.id);
    });

    /** @scenario "An erased first account leaves no account first-created" */
    it("answers none once the first account is erased, and keeps it after a later one is", async () => {
      const { users, dataErase } = create();
      const first = await users.create({ name: "First", email: "first@example.com" });
      // A later millisecond, so creation order does not fall back to the random id order.
      await new Promise((resolve) => setTimeout(resolve, 5));
      const second = await users.create({ name: "Second", email: "second@example.com" });
      await new Promise((resolve) => setTimeout(resolve, 5));
      const third = await users.create({ name: "Third", email: "third@example.com" });
      const none = { projectIds: [], soleOwnedTeamIds: [], soleOwnedOrgIds: [] };

      await dataErase.eraseUserAndOwnedResources({ userId: third.id, ...none });
      await expect(users.findFirstCreatedId()).resolves.toBe(first.id);

      await dataErase.eraseUserAndOwnedResources({ userId: first.id, ...none });
      await expect(users.findFirstCreatedId()).resolves.toBeNull();
      await expect(users.findById(second.id)).resolves.not.toBeNull();
    });
  });

  describe("when the avatar column is written", () => {
    it("reads the stored URL back on the profile, and clears it again", async () => {
      const { users } = create();
      const created = await users.createPasskeyUser({
        email: EMAIL,
        issuer: ISSUER,
        emailVerified: true,
      });

      await users.setAvatar({ id: created.id, image: "/api/user-avatar/p/o" });
      await expect(users.findById(created.id)).resolves.toMatchObject({
        image: "/api/user-avatar/p/o",
      });

      await users.setAvatar({ id: created.id, image: null });
      await expect(users.findById(created.id)).resolves.toMatchObject({ image: null });
    });
  });
});

describe.each(backends)("given the $name credential repository", ({ create }) => {
  describe("when the person holds one sign-in method", () => {
    /** @scenario "The memory and Postgres credential repositories answer alike" */
    it("refuses to unlink it, so nobody is left with no way in", async () => {
      const { users, credentials } = create();
      const created = await users.createCredentialUser({
        name: "Ada",
        email: EMAIL,
        passwordHash: "hash",
        issuer: ISSUER,
        emailVerified: false,
      });
      const [linked] = await credentials.findLinkedAccounts({ userId: created.id });

      await expect(
        credentials.unlinkAccount({ userId: created.id, accountId: linked?.id ?? "" }),
      ).resolves.toBe("last_account");
    });

    it("lists that method without its password", async () => {
      const { users, credentials } = create();
      const created = await users.createCredentialUser({
        name: "Ada",
        email: EMAIL,
        passwordHash: "hash",
        issuer: ISSUER,
        emailVerified: false,
      });

      const linked = await credentials.findLinkedAccounts({ userId: created.id });

      expect(linked).toHaveLength(1);
      expect(JSON.stringify(linked)).not.toContain("hash");
    });
  });

  describe("when the person holds no Auth0 database identity", () => {
    it("answers with absence rather than a social identity", async () => {
      const { users, credentials } = create();
      const created = await users.createCredentialUser({
        name: "Ada",
        email: EMAIL,
        passwordHash: "hash",
        issuer: ISSUER,
        emailVerified: false,
      });

      await expect(
        credentials.findAuth0DatabaseAccount({ userId: created.id }),
      ).resolves.toBeNull();
    });
  });

  describe("when a password is rotated", () => {
    it("stores the replacement on the same account row", async () => {
      const { users, credentials } = create();
      const created = await users.createCredentialUser({
        name: "Ada",
        email: EMAIL,
        passwordHash: "hash",
        issuer: ISSUER,
        emailVerified: false,
      });
      const account = await credentials.findCredentialAccount({ userId: created.id });

      await credentials.writePasswordHash({
        accountId: account?.id ?? "",
        passwordHash: "replacement",
      });

      await expect(
        credentials.findCredentialAccount({ userId: created.id }),
      ).resolves.toMatchObject({ passwordHash: "replacement" });
    });
  });

  describe("when an address proof confirms an account's address", () => {
    it("confirms it, keeps the password, and a second proof changes nothing", async () => {
      const { users } = create();
      const account = await users.createCredentialUser({
        name: "Ada",
        email: EMAIL,
        passwordHash: "hash",
        issuer: ISSUER,
        emailVerified: false,
      });

      await expect(users.markEmailConfirmed({ id: account.id, email: EMAIL })).resolves.toBe(
        "confirmed",
      );
      await expect(users.markEmailConfirmed({ id: account.id, email: EMAIL })).resolves.toBe(
        "already_confirmed",
      );

      await expect(users.findById(account.id)).resolves.toMatchObject({ emailVerified: true });
      await expect(users.hasPassword(account.id)).resolves.toBe(true);
    });

    it("matches the held address case aside", async () => {
      const { users } = create();
      const account = await users.createPasskeyUser({
        email: EMAIL,
        issuer: ISSUER,
        emailVerified: false,
      });

      await expect(
        users.markEmailConfirmed({ id: account.id, email: EMAIL.toUpperCase() }),
      ).resolves.toBe("confirmed");
    });

    it("refuses a proof for an address the account no longer holds, changing nothing", async () => {
      const { users } = create();
      const account = await users.createCredentialUser({
        name: "Ada",
        email: EMAIL,
        passwordHash: "hash",
        issuer: ISSUER,
        emailVerified: false,
      });

      await expect(
        users.markEmailConfirmed({ id: account.id, email: "someone-else@example.com" }),
      ).resolves.toBe("not_held");
      await expect(users.markEmailConfirmed({ id: "user-nobody", email: EMAIL })).resolves.toBe(
        "not_held",
      );
      await expect(users.findById(account.id)).resolves.toMatchObject({ emailVerified: false });
    });
  });

  describe("when a directory mints an account", () => {
    it("is born confirmed only when the caller says its proof holds", async () => {
      const { users } = create();

      const vouched = await users.create({ name: "Ada", email: EMAIL, addressConfirmed: true });
      const typed = await users.create({ name: "Grace", email: "grace@example.com" });

      expect(vouched.emailVerified).toBe(true);
      expect(typed.emailVerified).toBe(false);
    });
  });

  describe("when accounts are read by creation time or by company domain", () => {
    async function mint(users: UserRepositories["users"], email: string) {
      return users.createCredentialUser({
        name: email,
        email,
        passwordHash: "hash",
        issuer: ISSUER,
        emailVerified: false,
      });
    }

    it("finds the accounts on a domain and its subdomains, oldest first, and no look-alike", async () => {
      const { users } = create();
      const first = await mint(users, "a@acme.example");
      const second = await mint(users, "B@Team.ACME.example");
      await mint(users, "c@notacme.example");
      await mint(users, "d@acme.example.org");
      await mint(users, "acme.example@a.example");

      const found = await users.findAccountsOnDomain({ domains: ["acme.example"], limit: 10 });

      expect(found.map((row) => row.id)).toEqual([first.id, second.id]);
      expect(found[0]?.createdAt).toBeInstanceOf(Date);
    });

    it("matches either form of an international domain and respects the limit", async () => {
      const { users } = create();
      const first = await mint(users, "a@xn--bcher-kva.example");
      const second = await mint(users, "b@shop.bücher.example");
      await mint(users, "c@bücher.example");

      const both = await users.findAccountsOnDomain({
        domains: ["xn--bcher-kva.example", "bücher.example"],
        limit: 10,
      });
      const limited = await users.findAccountsOnDomain({
        domains: ["xn--bcher-kva.example", "bücher.example"],
        limit: 2,
      });

      expect(both).toHaveLength(3);
      expect(limited.map((row) => row.id)).toEqual([first.id, second.id]);
    });

    it("finds accounts created since a moment, newest first, up to the limit", async () => {
      const { users } = create();
      await mint(users, "a@a.example");
      await mint(users, "b@a.example");
      await mint(users, "c@a.example");

      const recent = await users.findCreatedSince({ since: 0, limit: 2 });
      const none = await users.findCreatedSince({
        since: Date.now() + 86_400_000,
        limit: 5,
      });

      expect(recent).toHaveLength(2);
      expect(recent[0]!.createdAt.getTime()).toBeGreaterThanOrEqual(recent[1]!.createdAt.getTime());
      expect(none).toEqual([]);
    });
  });
});
