/**
 * The card store's faults on real Postgres (ADR-228): a claim that dies inside its transaction, and
 * a claim and an erasure driven step by step through the claim's seams so they truly interleave.
 * Run by the repository integration test, so they never race the contract's serializable writes.
 */
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaShutdownService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { Temporal } from "@langwatch/time";
import { nanoid } from "nanoid";
import { afterAll, describe, expect, it } from "vitest";

import { erasedInboxOf } from "../../../../rules/sign-up-card.rules.ts";
import { PrismaSignUpCardRepository } from "../../prisma.sign-up-card.repository.ts";
import { scrubbedEventOf } from "./sign-up-card-store-contract.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const AT = Temporal.Instant.from("2001-03-01T12:00:00Z");
const namespace = nanoid(8)
  .toLowerCase()
  .replace(/[^a-z0-9]/g, "x");

const connection = DB_URL
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:organization:test:sign-up-card-faults"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL, log: ["error"] }))
  : null;

/** Every inbox and user this suite made, with its marker and tombstone inboxes, for cleanup. */
const inboxesMade: string[] = [];
const usersMade: string[] = [];

const key = (name: string) => `${name}${namespace}${nanoid(6).toLowerCase()}`.padEnd(64, "0");
const inboxFor = (name: string) => {
  const inbox = `${name}-${namespace}-${nanoid(4).toLowerCase()}@acme.example`;
  inboxesMade.push(inbox);
  return inbox;
};
const userFor = (name: string) => {
  const userId = `user_${name}_${namespace}`;
  usersMade.push(userId);
  return userId;
};

/** Registers the faults suite; skipped without a test database. */
export function faultsSuite(): void {
  afterAll(async () => {
    if (!connection) return;
    try {
      const inboxes = [...inboxesMade, ...usersMade.map((userId) => `account:${userId}`)].flatMap(
        (inbox) => [inbox, erasedInboxOf({ inbox })],
      );
      await connection.client.signUpCard.deleteMany({
        where: { OR: [{ inbox: { in: inboxes } }, { userIds: { hasSome: usersMade } }] },
      });
    } finally {
      await PrismaShutdownService.create().shutdown(connection);
    }
  });
  describe.skipIf(!connection)("PrismaSignUpCardRepository faults", () => {
    const plain = () => PrismaSignUpCardRepository.create(connection!.client);
    const liveRows = ({ inbox, userId }: { inbox?: string; userId?: string }) =>
      connection!.client.signUpCard.count({
        where: {
          ...(inbox ? { inbox } : {}),
          ...(userId ? { userIds: { has: userId } } : {}),
          erasedAt: null,
        },
      });

    /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
    it("commits nothing when a claim dies after its insert, inside its transaction", async () => {
      const inbox = inboxFor("crash");
      const crashing = PrismaSignUpCardRepository.create(connection!.client, {
        afterInsert: async () => {
          throw Object.assign(new Error("crashed"), { code: "test_claim_crashed" });
        },
      });

      await expect(
        crashing.claimCard({ inbox, userId: null, email: inbox, newCardKey: key("c"), at: AT }),
      ).rejects.toMatchObject({ code: "test_claim_crashed" });
      expect(await liveRows({ inbox })).toBe(0);
    });

    /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
    it("never writes a live row for an erased inbox", async () => {
      const inbox = inboxFor("tomb");
      await plain().eraseForPerson({
        userId: null,
        inboxes: [inbox],
        emails: [],
        newCardKeys: () => key("t"),
        scrubbedEventOf,
        at: AT,
      });

      await expect(
        plain().claimCard({ inbox, userId: null, email: inbox, newCardKey: key("l"), at: AT }),
      ).resolves.toEqual([]);
      expect(await liveRows({ inbox })).toBe(0);
    });

    /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
    it("leaves no live card when an inbox erasure commits between a claim's check and its insert", async () => {
      const inbox = inboxFor("race");
      let erasures = 0;
      const racing = PrismaSignUpCardRepository.create(connection!.client, {
        // The claim has found no tombstone; the erasure runs to its commit before the insert.
        afterTombstoneCheck: async () => {
          if (erasures++ > 0) return;
          await expect(
            plain().eraseForPerson({
              userId: null,
              inboxes: [inbox],
              emails: [],
              newCardKeys: () => key("e"),
              scrubbedEventOf,
              at: AT,
            }),
          ).resolves.toEqual({ erased: 0, scrubbedCardKeys: [] });
        },
      });

      const claimed = await racing.claimCard({
        inbox,
        userId: null,
        email: inbox,
        newCardKey: key("r"),
        at: AT,
      });

      expect(erasures).toBeGreaterThan(0);
      expect(
        await connection!.client.signUpCard.count({ where: { inbox: erasedInboxOf({ inbox }) } }),
      ).toBe(1);
      expect(await liveRows({ inbox })).toBe(0);
      expect(claimed).toEqual([]);
    });

    /** @scenario "Erasing an account finds its refusal card even when screening was off" */
    it("leaves no live card linked to an account erased between a claim's check and its insert", async () => {
      const inbox = inboxFor("acct");
      const userId = userFor("acct");
      let erasures = 0;
      const racing = PrismaSignUpCardRepository.create(connection!.client, {
        afterTombstoneCheck: async () => {
          if (erasures++ > 0) return;
          await plain().eraseForPerson({
            userId,
            inboxes: [],
            emails: [],
            newCardKeys: () => key("m"),
            scrubbedEventOf,
            at: AT,
          });
        },
      });

      const [cardKey] = await racing.claimCard({
        inbox,
        userId,
        email: inbox,
        newCardKey: key("a"),
        at: AT,
      });
      if (cardKey)
        await plain().keepDetails({
          cardKey,
          eventKey: "joined",
          details: { email: inbox, userId },
        });

      expect(await liveRows({ userId })).toBe(0);
      expect(await liveRows({ inbox })).toBe(0);
    });

    /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
    it("keeps the messages a lane failed to remove on the tombstone only, until cleared", async () => {
      const inbox = inboxFor("left");
      const [cardKey] = await plain().claimCard({
        inbox,
        userId: null,
        email: inbox,
        newCardKey: key("k"),
        at: AT,
      });
      const first = { channel: "C0SIGNUPS", ts: "1.000" };
      const second = { channel: "C0SIGNUPS", ts: "2.000" };
      await plain().keepLeftovers({ cardKey: cardKey!, refs: [first] });
      expect((await plain().findCard({ cardKey: cardKey! }))[0]?.erasedPost).toBeNull();

      await plain().eraseForPerson({
        userId: null,
        inboxes: [inbox],
        emails: [],
        newCardKeys: () => key("f"),
        scrubbedEventOf,
        at: AT,
      });
      await plain().keepLeftovers({ cardKey: cardKey!, refs: [first] });
      await plain().keepLeftovers({ cardKey: cardKey!, refs: [second] });
      expect((await plain().findCard({ cardKey: cardKey! }))[0]?.erasedPost).toEqual({
        search: null,
        leftovers: [first, second],
      });
      // A run that handled the first, while another run keeps a third: the second and third stay.
      const third = { channel: "C0SIGNUPS", ts: "3.000" };
      await Promise.all([
        plain().clearErasedPost({
          cardKey: cardKey!,
          handled: { search: null, leftovers: [first] },
        }),
        plain().keepLeftovers({ cardKey: cardKey!, refs: [third] }),
      ]);
      const kept = (await plain().findCard({ cardKey: cardKey! }))[0]?.erasedPost;
      expect(kept?.search).toBeNull();
      expect(kept?.leftovers).toHaveLength(2);
      expect(kept?.leftovers).toEqual(expect.arrayContaining([second, third]));
      await plain().clearErasedPost({ cardKey: cardKey!, handled: kept! });
      expect((await plain().findCard({ cardKey: cardKey! }))[0]?.erasedPost).toBeNull();
    });
  });
}
