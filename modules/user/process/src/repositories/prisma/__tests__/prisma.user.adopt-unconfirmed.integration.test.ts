/**
 * @vitest-environment node
 * Adopting an unfinished account against a real Postgres, by an address proof, a completed
 * password reset or a single sign-on: one transaction, memberships kept.
 * @see modules/user/specs/user.feature
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
  type PrismaConnection,
} from "@langwatch/prisma-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  USER_FACTS_PROCESS_NAME,
  USER_FACTS_RECORD_EMAIL_VERIFIED_INTENT,
} from "../../../rules/user-lifecycle-outbox.rules.ts";
import { UserEmailConfirmationService } from "../../../services/user-email-confirmation.service.ts";
import { PrismaUserRepository } from "../prisma.user.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const RUN = `adopt-${randomUUID()}`;
const CONNECTION = `local_ssoc_${RUN}`;
const PRE_PROOF_HASH = "pre-proof-hash";

describe.skipIf(!databaseUrl)("given accounts on addresses nobody has proven yet", () => {
  let connection: PrismaConnection;
  let organizationId: string;
  const seededUserIds: string[] = [];

  /**
   * An account holding a password, a social link, two subjects on one connection (the owner's,
   * which vouches, and another), a passkey and an authenticator app.
   */
  async function seedAccount({
    label,
    emailVerified,
    signedIn,
  }: {
    label: string;
    emailVerified: boolean;
    signedIn: boolean;
  }): Promise<string> {
    const client = connection.client;
    const { id } = await client.user.create({
      data: {
        email: `${label}@${RUN}.test`,
        emailVerified,
        signupConfirmationPending: !emailVerified,
        passkeySignupClaimHash: emailVerified ? null : "claim-hash",
        lastLoginAt: signedIn ? new Date() : null,
        twoFactorEnabled: true,
      },
    });
    await client.account.createMany({
      data: [
        { userId: id, provider: "credential", providerAccountId: id, password: PRE_PROOF_HASH },
        { userId: id, provider: "github", providerAccountId: `${RUN}-${label}` },
        { userId: id, provider: CONNECTION, providerAccountId: `${label}-owner` },
        { userId: id, provider: CONNECTION, providerAccountId: `${label}-stranger` },
      ],
    });
    await client.passkey.create({
      data: { userId: id, publicKey: "key", credentialID: `${RUN}-${label}`, deviceType: "x" },
    });
    await client.twoFactor.create({ data: { userId: id, secret: "totp", backupCodes: "codes" } });
    await client.organizationUser.create({ data: { userId: id, organizationId, role: "MEMBER" } });
    seededUserIds.push(id);

    return id;
  }

  /** The email verified intents user's fact outbox holds for one account. */
  function emailVerifiedIntents(userId: string) {
    return connection.client.processManagerOutbox.findMany({
      where: {
        processName: USER_FACTS_PROCESS_NAME,
        projectId: userId,
        intentType: USER_FACTS_RECORD_EMAIL_VERIFIED_INTENT,
      },
      select: { messageKey: true, payload: true },
    });
  }

  /** The test client, but the database answers `SELECT now()` with a clock the app never had. */
  function readingDatabaseClockAs(now: Date): PrismaConnection["client"] {
    const client = connection.client;
    return new Proxy(client, {
      get: (target, property) => {
        if (property === "$queryRaw") return async () => [{ now }];
        const value = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }

  /** The test client, but reading the clock while one of its transactions is open throws. */
  function refusingClockReadsInsideTransactions(): PrismaConnection["client"] {
    const client = connection.client;
    let open = 0;
    const runTransaction = Reflect.get(client, "$transaction") as (
      callback: (transaction: object) => Promise<unknown>,
      options?: object,
    ) => Promise<unknown>;
    return new Proxy(client, {
      get: (target, property) => {
        if (property === "$transaction")
          return async (callback: (transaction: object) => Promise<unknown>, options?: object) => {
            open += 1;
            try {
              return await runTransaction.call(target, callback, options);
            } finally {
              open -= 1;
            }
          };
        const value = Reflect.get(target, property);
        if (property === "$queryRaw" && typeof value === "function")
          return (...args: unknown[]) => {
            if (open > 0) throw new Error("the clock was read on a second pooled connection");
            return Reflect.apply(value, target, args);
          };
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }

  /** The test client, but every transaction it opens refuses an outbox append. */
  function refusingFactAppends(): PrismaConnection["client"] {
    const client = connection.client;
    const refusing = (transaction: object): object =>
      new Proxy(transaction, {
        get: (target, property) =>
          property === "processManagerOutbox"
            ? { createMany: () => Promise.reject(new Error("the outbox refused the append")) }
            : Reflect.get(target, property),
      });
    const runTransaction = Reflect.get(client, "$transaction") as (
      callback: (transaction: object) => Promise<unknown>,
      options?: object,
    ) => Promise<unknown>;
    return new Proxy(client, {
      get: (target, property) =>
        property === "$transaction"
          ? (callback: (transaction: object) => Promise<unknown>, options?: object) =>
              runTransaction.call(target, (transaction) => callback(refusing(transaction)), options)
          : Reflect.get(target, property),
    });
  }

  async function accountIdsBut({
    userId,
    keep,
  }: {
    userId: string;
    keep: { provider: string; providerAccountId?: string };
  }): Promise<string[]> {
    const rows = await connection.client.account.findMany({
      where: { userId, NOT: keep },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  async function standing(userId: string) {
    const client = connection.client;
    const [user, accounts, passkeys, authenticatorApps, memberships] = await Promise.all([
      client.user.findUniqueOrThrow({
        where: { id: userId },
        select: {
          emailVerified: true,
          signupConfirmationPending: true,
          passkeySignupClaimHash: true,
          twoFactorEnabled: true,
        },
      }),
      client.account.findMany({
        where: { userId },
        select: { provider: true, providerAccountId: true, password: true },
      }),
      client.passkey.count({ where: { userId } }),
      client.twoFactor.count({ where: { userId } }),
      client.organizationUser.count({ where: { userId, organizationId } }),
    ]);
    const links = accounts
      .map((account) => `${account.provider}:${account.providerAccountId}`)
      .toSorted();
    const password = accounts.find((account) => account.provider === "credential")?.password;

    return { ...user, links, password: password ?? null, passkeys, authenticatorApps, memberships };
  }

  beforeAll(async () => {
    if (!databaseUrl) throw new Error("Test database URL is required");
    connection = PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:user-adoption:test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }));
    organizationId = (
      await connection.client.organization.create({ data: { name: RUN, slug: RUN } })
    ).id;
  });

  afterAll(async () => {
    const client = connection.client;
    await client.processManagerOutbox.deleteMany({ where: { projectId: { in: seededUserIds } } });
    await client.organizationUser.deleteMany({ where: { organizationId } });
    await client.user.deleteMany({ where: { email: { contains: RUN } } });
    await client.organization.deleteMany({ where: { id: organizationId } });
    await client.$disconnect();
  });

  describe("when an address proof adopts one awaiting confirmation that was never signed into", () => {
    /** @scenario "Adopting an unfinished account confirms it and drops its pre-proof sign-in methods at once" */
    it("confirms it, drops every sign-in method and passkey, and keeps its membership", async () => {
      const users = PrismaUserRepository.create({ prisma: connection.client });
      const userId = await seedAccount({
        label: "unfinished",
        emailVerified: false,
        signedIn: false,
      });

      await expect(users.adoptUnconfirmed({ id: userId })).resolves.toBe("adopted");

      await expect(standing(userId)).resolves.toEqual({
        emailVerified: true,
        signupConfirmationPending: false,
        passkeySignupClaimHash: null,
        twoFactorEnabled: true,
        links: [],
        password: null,
        passkeys: 0,
        authenticatorApps: 1,
        memberships: 1,
      });
    });

    /** @scenario "Confirming an unfinished account's address records user's email verified fact" */
    it("commits one email verified intent with the adoption, keyed by the user alone", async () => {
      const users = PrismaUserRepository.create({ prisma: connection.client });
      const userId = await seedAccount({
        label: "verified-fact",
        emailVerified: false,
        signedIn: false,
      });

      await users.adoptUnconfirmed({ id: userId });

      await expect(emailVerifiedIntents(userId)).resolves.toEqual([
        {
          messageKey: `${userId}:email_verified`,
          payload: { tenantId: userId, userId, occurredAt: expect.any(Number) },
        },
      ]);
    });

    /** @scenario "Confirming an unfinished account's address records user's email verified fact" */
    it("dates the email verified intent by the database clock, not the app clock", async () => {
      const databaseClockMs = Date.UTC(2001, 0, 1);
      const users = PrismaUserRepository.create({
        prisma: readingDatabaseClockAs(new Date(databaseClockMs)),
      });
      const userId = await seedAccount({
        label: "db-clock",
        emailVerified: false,
        signedIn: false,
      });

      await users.adoptUnconfirmed({ id: userId });

      const [intent] = await emailVerifiedIntents(userId);
      if (!intent) throw new Error("expected one email verified intent");
      expect((intent.payload as { occurredAt: number }).occurredAt).toBe(databaseClockMs);
    });
  });

  describe("when a confirmation dates its email verified intent", () => {
    /** @scenario "A confirmation reads the database clock before it opens its transaction" */
    it("reads the clock before the transaction, so no transaction waits for a second connection", async () => {
      const users = PrismaUserRepository.create({
        prisma: refusingClockReadsInsideTransactions(),
      });
      const adopted = await seedAccount({
        label: "clock-adopt",
        emailVerified: false,
        signedIn: false,
      });
      const marked = await seedAccount({
        label: "clock-mark",
        emailVerified: false,
        signedIn: false,
      });

      await expect(users.adoptUnconfirmed({ id: adopted })).resolves.toBe("adopted");
      await expect(
        users.markEmailConfirmed({ id: marked, email: `clock-mark@${RUN}.test` }),
      ).resolves.toBe("confirmed");
      await expect(users.appendEmailVerifiedFact({ id: marked })).resolves.toBeUndefined();
    });
  });

  describe("when the account is confirmed, or has been signed into", () => {
    /** @scenario "Adoption refuses an account that is confirmed or has been signed into" */
    it("names why and changes nothing", async () => {
      const users = PrismaUserRepository.create({ prisma: connection.client });
      const confirmed = await seedAccount({
        label: "confirmed",
        emailVerified: true,
        signedIn: false,
      });
      const used = await seedAccount({ label: "used", emailVerified: false, signedIn: true });
      const before = { confirmed: await standing(confirmed), used: await standing(used) };

      await expect(users.adoptUnconfirmed({ id: confirmed })).resolves.toBe("already_confirmed");
      await expect(users.adoptUnconfirmed({ id: used })).resolves.toBe("signed_in");

      await expect(standing(confirmed)).resolves.toEqual(before.confirmed);
      await expect(standing(used)).resolves.toEqual(before.used);
    });

    /** @scenario "A refused sign-up-link adoption records no email verified fact" */
    it("commits no email verified intent", async () => {
      const users = PrismaUserRepository.create({ prisma: connection.client });
      const confirmed = await seedAccount({
        label: "confirmed-no-fact",
        emailVerified: true,
        signedIn: false,
      });
      const used = await seedAccount({
        label: "used-no-fact",
        emailVerified: false,
        signedIn: true,
      });

      await expect(users.adoptUnconfirmed({ id: confirmed })).resolves.toBe("already_confirmed");
      await expect(users.adoptUnconfirmed({ id: used })).resolves.toBe("signed_in");

      await expect(emailVerifiedIntents(confirmed)).resolves.toEqual([]);
      await expect(emailVerifiedIntents(used)).resolves.toEqual([]);
    });
  });

  describe("when a completed password reset adopts one awaiting confirmation that was signed into", () => {
    /** @scenario "A completed password reset adopts an unconfirmed account, keeping only the password it set" */
    /** @scenario "Adopting an account by a proof removes the two-step verification enrolled before it" */
    it("drops every link, the passkey and the authenticator app, keeps the password unchanged and leaves the address unconfirmed", async () => {
      const users = PrismaUserRepository.create({ prisma: connection.client });
      const userId = await seedAccount({ label: "reset", emailVerified: false, signedIn: true });

      const removed = await accountIdsBut({ userId, keep: { provider: "credential" } });

      await expect(
        users.adoptByPasswordReset({ id: userId, email: `RESET@${RUN}.test` }),
      ).resolves.toEqual({
        outcome: "adopted",
        droppedWaysIn: 5,
        removedAccountIds: expect.arrayContaining(removed),
      });
      expect(removed).toHaveLength(3);

      await expect(standing(userId)).resolves.toEqual({
        emailVerified: false,
        signupConfirmationPending: true,
        passkeySignupClaimHash: null,
        twoFactorEnabled: false,
        links: [`credential:${userId}`],
        password: PRE_PROOF_HASH,
        passkeys: 0,
        authenticatorApps: 0,
        memberships: 1,
      });
    });
  });

  describe("when a completed password reset meets a confirmed account, or one holding another address", () => {
    /** @scenario "A completed password reset leaves a confirmed account's sign-in methods alone" */
    it("names why and changes nothing", async () => {
      const users = PrismaUserRepository.create({ prisma: connection.client });
      const confirmed = await seedAccount({
        label: "reset-confirmed",
        emailVerified: true,
        signedIn: true,
      });
      const moved = await seedAccount({
        label: "reset-moved",
        emailVerified: false,
        signedIn: true,
      });
      const before = { confirmed: await standing(confirmed), moved: await standing(moved) };

      await expect(
        users.adoptByPasswordReset({ id: confirmed, email: `reset-confirmed@${RUN}.test` }),
      ).resolves.toEqual({ outcome: "already_confirmed", droppedWaysIn: 0, removedAccountIds: [] });
      await expect(
        users.adoptByPasswordReset({ id: moved, email: `elsewhere@${RUN}.test` }),
      ).resolves.toEqual({ outcome: "not_held", droppedWaysIn: 0, removedAccountIds: [] });

      await expect(standing(confirmed)).resolves.toEqual(before.confirmed);
      await expect(standing(moved)).resolves.toEqual(before.moved);
    });
  });

  describe("when a single sign-on adopts one awaiting confirmation that was signed into", () => {
    /** @scenario "A single sign-on adopts an unconfirmed account, keeping only the link that vouched" */
    /** @scenario "Adopting an account by a proof removes the two-step verification enrolled before it" */
    it("keeps only the vouching link unchanged, dropping every other way in, and leaves the address unconfirmed", async () => {
      const users = PrismaUserRepository.create({ prisma: connection.client });
      const userId = await seedAccount({ label: "sso", emailVerified: false, signedIn: true });

      const removed = await accountIdsBut({
        userId,
        keep: { provider: CONNECTION, providerAccountId: "sso-owner" },
      });

      await expect(
        users.adoptByFederatedSignIn({
          id: userId,
          email: `SSO@${RUN}.test`,
          vouchedBy: { provider: CONNECTION, providerAccountId: "sso-owner" },
          vouchingLinkWritten: true,
        }),
      ).resolves.toEqual({
        outcome: "adopted",
        droppedWaysIn: 5,
        removedAccountIds: expect.arrayContaining(removed),
      });
      expect(removed).toHaveLength(3);

      await expect(standing(userId)).resolves.toEqual({
        emailVerified: false,
        signupConfirmationPending: true,
        passkeySignupClaimHash: null,
        twoFactorEnabled: false,
        links: [`${CONNECTION}:sso-owner`],
        password: null,
        passkeys: 0,
        authenticatorApps: 0,
        memberships: 1,
      });
    });
  });

  describe("when two single sign-on arrivals compete for one account, each through its own link", () => {
    /** @scenario "A competing arrival whose vouching link another adoption removed deletes nothing" */
    it("refuses the second with link_gone, so the first arrival's link stays", async () => {
      const users = PrismaUserRepository.create({ prisma: connection.client });
      const userId = await seedAccount({ label: "race", emailVerified: false, signedIn: true });
      const email = `race@${RUN}.test`;

      const first = await users.adoptByFederatedSignIn({
        id: userId,
        email,
        vouchedBy: { provider: CONNECTION, providerAccountId: "race-owner" },
        vouchingLinkWritten: true,
      });
      const second = await users.adoptByFederatedSignIn({
        id: userId,
        email,
        vouchedBy: { provider: CONNECTION, providerAccountId: "race-other" },
        vouchingLinkWritten: true,
      });

      expect({ first: first.outcome, second, links: (await standing(userId)).links }).toEqual({
        first: "adopted",
        second: { outcome: "link_gone", droppedWaysIn: 0, removedAccountIds: [] },
        links: [`${CONNECTION}:race-owner`],
      });
    });

    /** @scenario "A competing arrival whose vouching link another adoption removed deletes nothing" */
    it("refuses an arrival through a removed link on a confirmed account too", async () => {
      const users = PrismaUserRepository.create({ prisma: connection.client });
      const userId = await seedAccount({ label: "race-done", emailVerified: true, signedIn: true });

      const adoption = await users.adoptByFederatedSignIn({
        id: userId,
        email: `race-done@${RUN}.test`,
        vouchedBy: { provider: CONNECTION, providerAccountId: "race-done-removed" },
        vouchingLinkWritten: true,
      });

      expect(adoption).toEqual({ outcome: "link_gone", droppedWaysIn: 0, removedAccountIds: [] });
    });
  });

  describe("when a single sign-on meets a confirmed account, or one holding another address", () => {
    /** @scenario "A single sign-on leaves a confirmed account's sign-in methods alone" */
    it("names why and changes nothing", async () => {
      const users = PrismaUserRepository.create({ prisma: connection.client });
      const confirmed = await seedAccount({
        label: "sso-confirmed",
        emailVerified: true,
        signedIn: true,
      });
      const moved = await seedAccount({ label: "sso-moved", emailVerified: false, signedIn: true });
      const before = { confirmed: await standing(confirmed), moved: await standing(moved) };

      const vouchedBy = { provider: CONNECTION, providerAccountId: "sso-confirmed-owner" };
      await expect(
        users.adoptByFederatedSignIn({
          id: confirmed,
          email: `sso-confirmed@${RUN}.test`,
          vouchedBy,
          vouchingLinkWritten: true,
        }),
      ).resolves.toEqual({ outcome: "already_confirmed", droppedWaysIn: 0, removedAccountIds: [] });
      await expect(
        users.adoptByFederatedSignIn({
          id: moved,
          email: `elsewhere@${RUN}.test`,
          vouchedBy,
          vouchingLinkWritten: true,
        }),
      ).resolves.toEqual({ outcome: "not_held", droppedWaysIn: 0, removedAccountIds: [] });

      await expect(standing(confirmed)).resolves.toEqual(before.confirmed);
      await expect(standing(moved)).resolves.toEqual(before.moved);
    });
  });

  describe("when a single sign-on asks what adopting an account would remove", () => {
    /** @scenario "Before a single sign-on adopts an account it learns what the adoption would remove" */
    it("counts every way in but the vouching link and the authenticator app, and changes nothing", async () => {
      const users = PrismaUserRepository.create({ prisma: connection.client });
      const unconfirmed = await seedAccount({
        label: "count",
        emailVerified: false,
        signedIn: true,
      });
      const confirmed = await seedAccount({
        label: "count-confirmed",
        emailVerified: true,
        signedIn: true,
      });
      const before = await standing(unconfirmed);
      const count = (id: string, email: string, label: string) =>
        users.countFederatedAdoptionDrops({
          id,
          email,
          vouchedBy: { provider: CONNECTION, providerAccountId: `${label}-owner` },
        });

      expect({
        unconfirmed: await count(unconfirmed, `COUNT@${RUN}.test`, "count"),
        confirmed: await count(confirmed, `count-confirmed@${RUN}.test`, "count-confirmed"),
        moved: await count(unconfirmed, `elsewhere@${RUN}.test`, "count"),
      }).toEqual({ unconfirmed: 5, confirmed: 0, moved: 0 });
      await expect(standing(unconfirmed)).resolves.toEqual(before);
    });
  });

  describe("when the only thing a single sign-on would remove is an authenticator app", () => {
    /** @scenario "An adoption by a proof reports every way in and two-step enrolment it removed" */
    it("reports that removal, as many as asking first counted", async () => {
      const client = connection.client;
      const { id } = await client.user.create({
        data: { email: `totp-only@${RUN}.test`, emailVerified: false, lastLoginAt: new Date() },
      });
      const vouchedBy = { provider: CONNECTION, providerAccountId: "totp-only-owner" };
      await client.account.create({ data: { userId: id, ...vouchedBy } });
      await client.twoFactor.create({ data: { userId: id, secret: "totp", backupCodes: "codes" } });
      const users = PrismaUserRepository.create({ prisma: client });
      const proof = { id, email: `totp-only@${RUN}.test`, vouchedBy, vouchingLinkWritten: true };

      const counted = await users.countFederatedAdoptionDrops(proof);
      const adoption = await users.adoptByFederatedSignIn(proof);

      expect({ counted, adoption }).toEqual({
        counted: 1,
        adoption: { outcome: "adopted", droppedWaysIn: 1, removedAccountIds: [] },
      });
    });
  });

  describe("when an address proof confirms a sign-up still waiting for its mailed link", () => {
    /** @scenario "Confirming an address by any proof ends the sign-up's wait for its mailed link" */
    it("confirms the address and ends the wait", async () => {
      const users = PrismaUserRepository.create({ prisma: connection.client });
      const userId = await seedAccount({ label: "link", emailVerified: false, signedIn: false });

      await expect(
        users.markEmailConfirmed({ id: userId, email: `link@${RUN}.test` }),
      ).resolves.toBe("confirmed");

      await expect(standing(userId)).resolves.toMatchObject({
        emailVerified: true,
        signupConfirmationPending: false,
      });
    });
  });

  describe("when a proof confirms an address through markEmailConfirmed", () => {
    /** @scenario "Confirming an address by a proof records user's email verified fact" */
    it("commits one email verified intent, and none again, for a wrong address or a repeat", async () => {
      const users = PrismaUserRepository.create({ prisma: connection.client });
      const userId = await seedAccount({
        label: "confirm-fact",
        emailVerified: false,
        signedIn: false,
      });
      const email = `confirm-fact@${RUN}.test`;

      await expect(
        users.markEmailConfirmed({ id: userId, email: `other@${RUN}.test` }),
      ).resolves.toBe("not_held");
      await expect(emailVerifiedIntents(userId)).resolves.toEqual([]);

      await expect(users.markEmailConfirmed({ id: userId, email })).resolves.toBe("confirmed");
      await expect(users.markEmailConfirmed({ id: userId, email })).resolves.toBe(
        "already_confirmed",
      );

      await expect(emailVerifiedIntents(userId)).resolves.toEqual([
        {
          messageKey: `${userId}:email_verified`,
          payload: { tenantId: userId, userId, occurredAt: expect.any(Number) },
        },
      ]);
    });
  });

  describe("when identity's projection confirmed the address before user confirms it", () => {
    /** @scenario "Confirming an address by a proof records user's email verified fact" */
    it("answers already_confirmed and the service restates one email verified intent, and none again", async () => {
      const users = PrismaUserRepository.create({ prisma: connection.client });
      const confirmation = UserEmailConfirmationService.create({ repository: users });
      const userId = await seedAccount({
        label: "identity-first",
        emailVerified: false,
        signedIn: false,
      });
      const email = `identity-first@${RUN}.test`;
      // As identity's projection writes it: the row flipped, no fact recorded.
      await connection.client.user.update({ where: { id: userId }, data: { emailVerified: true } });
      const once = [
        {
          messageKey: `${userId}:email_verified`,
          payload: { tenantId: userId, userId, occurredAt: expect.any(Number) },
        },
      ];

      await expect(users.markEmailConfirmed({ id: userId, email })).resolves.toBe(
        "already_confirmed",
      );
      await expect(emailVerifiedIntents(userId)).resolves.toEqual([]);
      await expect(confirmation.markEmailConfirmed({ userId, email })).resolves.toBe(
        "already_confirmed",
      );
      await expect(emailVerifiedIntents(userId)).resolves.toEqual(once);
      await expect(confirmation.markEmailConfirmed({ userId, email })).resolves.toBe(
        "already_confirmed",
      );
      await expect(emailVerifiedIntents(userId)).resolves.toEqual(once);
    });
  });

  describe("when the email verified fact cannot be appended", () => {
    /** @scenario "A confirmation whose email verified fact cannot be appended changes nothing" */
    it("rejects and leaves the address unconfirmed", async () => {
      const users = PrismaUserRepository.create({ prisma: refusingFactAppends() });
      const userId = await seedAccount({
        label: "append-fails",
        emailVerified: false,
        signedIn: false,
      });

      await expect(
        users.markEmailConfirmed({ id: userId, email: `append-fails@${RUN}.test` }),
      ).rejects.toThrow("the outbox refused the append");

      await expect(standing(userId)).resolves.toMatchObject({
        emailVerified: false,
        signupConfirmationPending: true,
      });
      await expect(emailVerifiedIntents(userId)).resolves.toEqual([]);
    });

    /** @scenario "A restate whose email verified fact cannot be appended still answers already confirmed" */
    it("answers already_confirmed to a reset of a confirmed address, which stays confirmed", async () => {
      const users = PrismaUserRepository.create({ prisma: refusingFactAppends() });
      const confirmation = UserEmailConfirmationService.create({ repository: users });
      const userId = await seedAccount({
        label: "restate-fails",
        emailVerified: true,
        signedIn: false,
      });

      await expect(
        confirmation.adoptByPasswordReset({ userId, email: `restate-fails@${RUN}.test` }),
      ).resolves.toMatchObject({ outcome: "already_confirmed" });

      await expect(standing(userId)).resolves.toMatchObject({ emailVerified: true });
      await expect(emailVerifiedIntents(userId)).resolves.toEqual([]);
    });
  });

  describe("when the account does not exist", () => {
    it("answers no_account", async () => {
      const users = PrismaUserRepository.create({ prisma: connection.client });

      await expect(users.adoptUnconfirmed({ id: `${RUN}-nobody` })).resolves.toBe("no_account");
    });
  });
});
