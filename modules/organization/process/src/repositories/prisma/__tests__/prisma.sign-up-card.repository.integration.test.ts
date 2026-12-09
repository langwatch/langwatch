/**
 * @vitest-environment node
 * One contract for the sign-up card store (ADR-228), run against the memory and Prisma versions:
 * details merged per event key, the saved state, the flood reads, erasure and the sweep.
 * @see specs/internal-notices/sign-up-cards.feature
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

import type { SignUpCardState } from "../../../rules/sign-up-card-state.rules.ts";
import { MemorySignUpCardRepository } from "../../memory/memory.sign-up-card.repository.ts";
import type { SignUpCardRepository } from "../../sign-up-card.repository.ts";
import { PrismaSignUpCardRepository } from "../prisma.sign-up-card.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
// Long past, so the sweeps below reach only this suite's own rows in a shared database.
const START = Temporal.Instant.from("2001-02-01T12:00:00Z").add({
  seconds: Math.floor(Math.random() * 1e6),
});
const namespace = nanoid(8)
  .toLowerCase()
  .replace(/[^a-z0-9]/g, "x");

const connection = DB_URL
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:organization:test:sign-up-card-repository"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL, log: ["error"] }))
  : null;

afterAll(async () => {
  if (!connection) return;
  try {
    await connection.client.signUpCard.deleteMany({
      where: {
        OR: [
          { email: { contains: `-${namespace}-` } },
          { inbox: { contains: `-${namespace}-` } },
          { cardKey: { contains: namespace } },
        ],
      },
    });
  } finally {
    await PrismaShutdownService.create().shutdown(connection);
  }
});

const stores: readonly (readonly [string, SignUpCardRepository])[] = [
  ["memory", MemorySignUpCardRepository.create()],
  ...(connection
    ? [["prisma", PrismaSignUpCardRepository.create(connection.client)] as const]
    : []),
];

const stateFor = ({
  email,
  verdict,
  announcement,
  userId = null,
}: {
  email: string;
  verdict: "refused" | "allowed";
  announcement: SignUpCardState["announcement"];
  userId?: string | null;
}): SignUpCardState => ({
  email,
  verdict: { word: verdict, at: START.epochMilliseconds, rank: 1 },
  decidedBy: { kind: "rule", words: "Trash email" },
  doors: [{ door: "email", at: START.epochMilliseconds }],
  company: null,
  userId,
  lines: [{ key: "refused:1", at: START.epochMilliseconds, words: "Refused · Email" }],
  appliedKeys: ["refused:1"],
  announcement,
  postedVerdict: null,
  decidedAt: null,
});

describe.each(stores)("SignUpCardRepository (%s)", (store, repository) => {
  const scope = `${store}-${namespace}-${nanoid(6).toLowerCase()}`;
  const keyOf = (name: string) => `${name}${scope}`.padEnd(64, "0").slice(0, 64);

  async function card({
    name,
    minutes = 0,
    state,
    userId = null,
  }: {
    name: string;
    minutes?: number;
    state?: SignUpCardState;
    userId?: string | null;
  }) {
    const email = `${name}-${scope}@acme.example`;
    const [cardKey] = await repository.claimCard({
      inbox: email,
      userId,
      email,
      newCardKey: keyOf(name),
      at: START.add({ minutes }),
    });
    if (!cardKey) throw new Error("a fresh inbox should get a card");
    await repository.keepDetails({ cardKey, eventKey: "refused:1", details: { email } });
    if (state) {
      await repository.save({
        cardKey,
        // Shown at the minute the card began, so the flood count reads this suite's own clock.
        state: { ...state, email, announcedAt: START.add({ minutes }).epochMilliseconds },
        postedLineKeys: ["refused:1"],
        pendingLineKey: null,
        slackChannel: "C0SIGNUPS",
        slackTs: "1796750100.000100",
        scrubs: 0,
      });
    }
    return { cardKey, email };
  }

  it("keeps one card per inbox and each event's details once, merging a second event's", async () => {
    const { cardKey, email } = await card({ name: "a" });
    await expect(
      repository.claimCard({
        inbox: email,
        userId: null,
        email: "a+2@acme.example",
        newCardKey: keyOf("a2"),
        at: START.add({ minutes: 9 }),
      }),
    ).resolves.toEqual([cardKey]);
    await repository.keepDetails({
      cardKey,
      eventKey: "refused:1",
      details: { email: "other@acme.example" },
    });
    await repository.keepDetails({
      cardKey,
      eventKey: "company:acme",
      details: { email, companyName: "ACME" },
    });

    const [found] = await repository.findCard({ cardKey });
    expect(found?.email).toBe(email);
    expect(found?.details).toEqual({
      "refused:1": { email },
      "company:acme": { email, companyName: "ACME" },
    });
    expect(found?.createdAt.epochMilliseconds).toBe(START.epochMilliseconds);
    expect(await repository.findCard({ cardKey: keyOf("missing") })).toEqual([]);
  });

  it("stores the folded state, the posted lines and the Slack message, and reads them back", async () => {
    const state = stateFor({
      email: "",
      verdict: "allowed",
      announcement: "card",
      userId: "user_b",
    });
    const { cardKey, email } = await card({ name: "b", state });

    const [found] = await repository.findCard({ cardKey });
    expect(found).toMatchObject({
      state: { ...state, email },
      postedLineKeys: ["refused:1"],
      pendingLineKey: null,
      slackChannel: "C0SIGNUPS",
      slackTs: "1796750100.000100",
    });
  });

  /** @scenario "Past 10 refusals in 15 minutes the rest wait for one digest" */
  it("counts shown refusals from an instant and lists the held ones oldest first", async () => {
    const since = START.add({ minutes: 100 });
    const refused = (announcement: SignUpCardState["announcement"]) =>
      stateFor({ email: "", verdict: "refused", announcement });
    await card({ name: "c", minutes: 99, state: refused("card") });
    await card({ name: "d", minutes: 101, state: refused("card") });
    const held = await card({ name: "e", minutes: 102, state: refused("held") });
    await card({
      name: "f",
      minutes: 103,
      state: stateFor({ email: "", verdict: "allowed", announcement: "card" }),
    });
    await card({ name: "g", minutes: 104 });

    const counted = await repository.countRefusalsShownSince({ since });
    expect(counted).toBeGreaterThanOrEqual(2);
    const mine = (await repository.findHeld({ limit: 1_000 })).filter((row) =>
      row.email.includes(scope),
    );
    expect(mine.map((row) => row.cardKey)).toEqual([held.cardKey]);
    // A held card staff accepted since is no refusal, and never takes a slot from one.
    await card({
      name: "e0",
      minutes: -1_000_000,
      state: stateFor({ email: "", verdict: "allowed", announcement: "held" }),
    });
    expect((await repository.findHeld({ limit: 1 })).map((row) => row.cardKey)).not.toContain(
      keyOf("e0"),
    );
  });

  /** @scenario "Erasing an account finds its refusal card even when screening was off" */
  it("refuses a card for an account erased before it had any, and links the account on claim", async () => {
    const userId = `user_marker_${scope}`;
    await repository.eraseForPerson({
      userId,
      inboxes: [],
      emails: [],
      newCardKeys: () => keyOf(`w${nanoid(4).toLowerCase()}`),
      at: START.add({ minutes: 850 }),
    });
    const inbox = `marker-${scope}@acme.example`;
    await expect(
      repository.claimCard({ inbox, userId, email: inbox, newCardKey: keyOf("x"), at: START }),
    ).resolves.toEqual([]);

    const other = `linked-${scope}@acme.example`;
    const [cardKey] = await repository.claimCard({
      inbox: other,
      userId: `user_linked_${scope}`,
      email: other,
      newCardKey: keyOf("y"),
      at: START,
    });
    expect((await repository.findCard({ cardKey: cardKey! }))[0]?.userIds).toEqual([
      `user_linked_${scope}`,
    ]);
  });

  /** @scenario "Slack down never touches the sign-up, and the card is posted once it is back" */
  it("keeps an unsent event until it is cleared, and never one of an erased card", async () => {
    const { cardKey, email } = await card({ name: "u", minutes: 800 });
    const data = {
      // The event's own card key is opaque to the store: any hex key.
      cardKey: "c".repeat(64),
      eventKey: "b".repeat(64),
      kind: "refused" as const,
      door: "email" as const,
      refusal: "disposable_email" as const,
      occurredAt: START.epochMilliseconds,
    };
    await repository.keepUnsent({ cardKey, eventKey: data.eventKey, data });
    const mine = async () =>
      (await repository.findUnsent({ limit: 1_000 })).filter((one) => one.cardKey === cardKey);
    expect(await mine()).toEqual([{ cardKey, eventKey: data.eventKey, data }]);
    await repository.clearUnsent({ cardKey, eventKey: data.eventKey });
    expect(await mine()).toEqual([]);

    await repository.keepUnsent({ cardKey, eventKey: data.eventKey, data });
    await repository.eraseForPerson({
      userId: null,
      inboxes: [email],
      emails: [],
      newCardKeys: () => keyOf(`v${nanoid(4).toLowerCase()}`),
      at: START.add({ minutes: 801 }),
    });
    expect(await mine()).toEqual([]);
  });

  /** @scenario "Erasing a person deletes their card, and cards are swept with the attempts" */
  it("turns an erased person's cards into tombstones that refuse a new card, and sweeps them", async () => {
    const userId = `user_${scope}`;
    const linked = await card({
      name: "h",
      minutes: 500,
      state: stateFor({ email: "", verdict: "allowed", announcement: "card", userId }),
      userId,
    });
    const byAddress = await card({ name: "i", minutes: 500 });
    const unseen = `k-${scope}@acme.example`;
    const at = START.add({ minutes: 600 });

    await expect(
      repository.eraseForPerson({
        userId,
        inboxes: [byAddress.email, unseen],
        emails: [],
        newCardKeys: () => keyOf(`t${nanoid(4).toLowerCase()}`),
        at,
      }),
    ).resolves.toEqual({ erased: 2, scrubbedCardKeys: [] });
    for (const { cardKey } of [linked, byAddress]) {
      const [row] = await repository.findCard({ cardKey });
      expect(row).toMatchObject({
        erased: true,
        email: "",
        details: {},
        state: null,
        slackTs: null,
      });
      expect(row?.createdAt.epochMilliseconds).toBe(at.epochMilliseconds);
    }
    const claim = (inbox: string, claimant: string | null) =>
      repository.claimCard({
        inbox,
        userId: claimant,
        email: inbox,
        newCardKey: keyOf(`n${nanoid(4).toLowerCase()}`),
        at,
      });
    await expect(claim(linked.email, null)).resolves.toEqual([]);
    await repository.keepDetails({
      cardKey: linked.cardKey,
      eventKey: "late",
      details: { email: linked.email },
    });
    expect((await repository.findCard({ cardKey: linked.cardKey }))[0]?.details).toEqual({});
    await expect(claim(unseen, null)).resolves.toEqual([]);
    await expect(claim(`fresh-${scope}@acme.example`, userId)).resolves.toEqual([]);
    await repository.save({
      cardKey: linked.cardKey,
      state: stateFor({ email: linked.email, verdict: "allowed", announcement: "card" }),
      postedLineKeys: [],
      pendingLineKey: null,
      slackChannel: null,
      slackTs: null,
      scrubs: 0,
    });
    expect((await repository.findCard({ cardKey: linked.cardKey }))[0]?.state).toBeNull();

    const old = await card({ name: "j", minutes: -10 });
    await expect(
      repository.deleteCreatedBefore({ before: START.subtract({ minutes: 5 }) }),
    ).resolves.toBeGreaterThanOrEqual(1);
    expect(await repository.findCard({ cardKey: old.cardKey })).toEqual([]);
    await repository.deleteCreatedBefore({ before: at.add({ minutes: 1 }) });
    expect(await repository.findCard({ cardKey: linked.cardKey })).toEqual([]);
  });

  /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
  it("links every account on one inbox; erasing one scrubs it and keeps the card, the only one tombstones it", async () => {
    const first = `user_first_${scope}`;
    const second = `user_second_${scope}`;
    const inbox = `two-${scope}@acme.example`;
    const secondEmail = `two-qa-${scope}@acme.example`;
    const claim = (userId: string, email: string) =>
      repository.claimCard({ inbox, userId, email, newCardKey: keyOf("two"), at: START });
    const [cardKey] = await claim(first, inbox);
    await repository.keepDetails({
      cardKey: cardKey!,
      eventKey: "e1",
      details: { email: inbox, userId: first },
    });
    await expect(claim(second, secondEmail)).resolves.toEqual([cardKey]);
    await repository.keepDetails({
      cardKey: cardKey!,
      eventKey: "e2",
      details: { email: secondEmail, userId: second, companyName: "Second Co" },
    });
    const base = stateFor({ email: inbox, verdict: "allowed", announcement: "card" });
    const allowedMove = { key: "e1", word: "allowed", at: 1, rank: 1, userId: first } as const;
    const heldMove = { key: "e2", word: "held", at: 2, rank: 1, userId: second } as const;
    await repository.save({
      cardKey: cardKey!,
      state: {
        ...base,
        verdict: { ...heldMove },
        decidedBy: { kind: "rule", words: "Random-looking address" },
        decidedAt: { at: 2, rank: 1, key: "e2" },
        signals: ["random_address"],
        moves: [
          { ...allowedMove, decidedBy: { kind: "rule", words: "No warning signs" }, signals: [] },
          {
            ...heldMove,
            decidedBy: { kind: "rule", words: "Random-looking address" },
            signals: ["random_address"],
          },
        ],
        company: { name: "Second Co", seriesCount: 0, at: 1, counts: {} },
        userId: first,
        lines: [
          { key: "e1", at: 1, words: "Allowed" },
          { key: "e2", at: 2, words: "Held" },
        ],
        appliedKeys: ["e1"],
      },
      postedLineKeys: ["e1", "e2"],
      pendingLineKey: null,
      slackChannel: "C0SIGNUPS",
      slackTs: "1796750100.000200",
      scrubs: 0,
    });
    expect((await repository.findCard({ cardKey: cardKey! }))[0]?.userIds).toEqual([first, second]);

    await expect(
      repository.eraseForPerson({
        userId: second,
        inboxes: [],
        emails: [],
        newCardKeys: () => keyOf(`s${nanoid(4).toLowerCase()}`),
        at: START.add({ minutes: 900 }),
      }),
    ).resolves.toEqual({ erased: 0, scrubbedCardKeys: [cardKey] });
    const [scrubbed] = await repository.findCard({ cardKey: cardKey! });
    expect(scrubbed).toMatchObject({
      erased: false,
      email: inbox,
      userIds: [first],
      details: { e1: { email: inbox, userId: first } },
      postedLineKeys: ["e1", "e2"],
      scrubbedLineKeys: ["e2"],
      scrubs: 1,
    });
    // The verdict and who decided are the first account's own again; the erased one's are inert.
    expect(scrubbed?.state).toMatchObject({
      verdict: { word: "allowed", key: "e1", userId: first },
      decidedBy: { kind: "rule", words: "No warning signs" },
      decidedAt: { key: "e1" },
      signals: [],
      lines: [{ key: "e1", at: 1, words: "Allowed" }],
    });
    expect(scrubbed?.state?.appliedKeys).toContain("e2");
    expect(JSON.stringify(scrubbed)).not.toContain(second);
    expect(JSON.stringify(scrubbed)).not.toContain(secondEmail);
    expect(JSON.stringify(scrubbed)).not.toContain("Second Co");
    expect(JSON.stringify(scrubbed)).not.toContain("Random-looking");
    // A lane that read the card before the scrub cannot write the old state back.
    await expect(
      repository.save({
        cardKey: cardKey!,
        state: base,
        postedLineKeys: ["e1", "e2"],
        pendingLineKey: null,
        slackChannel: "C0SIGNUPS",
        slackTs: "1796750100.000200",
        scrubs: 0,
      }),
    ).rejects.toThrow("scrubbed");
    // A request that claimed before the erasure cannot bring the account back with its details.
    await repository.keepDetails({
      cardKey: cardKey!,
      eventKey: "e3",
      details: { email: secondEmail, userId: second },
    });
    expect((await repository.findCard({ cardKey: cardKey! }))[0]).toMatchObject({
      userIds: [first],
      details: { e1: { email: inbox, userId: first } },
    });
    expect(JSON.stringify(await repository.findCard({ cardKey: cardKey! }))).not.toContain(second);
    await expect(
      repository.claimCard({
        inbox: `other-${scope}@acme.example`,
        userId: second,
        email: `other-${scope}@acme.example`,
        newCardKey: keyOf("other"),
        at: START,
      }),
    ).resolves.toEqual([]);
    await expect(claim(first, inbox)).resolves.toEqual([cardKey]);
    await repository.clearScrubbed({ cardKey: cardKey!, lineKeys: ["e2"] });
    expect((await repository.findCard({ cardKey: cardKey! }))[0]).toMatchObject({
      postedLineKeys: ["e1"],
      scrubbedLineKeys: [],
    });

    await expect(
      repository.eraseForPerson({
        userId: first,
        inboxes: [],
        emails: [],
        newCardKeys: () => keyOf(`s${nanoid(4).toLowerCase()}`),
        at: START.add({ minutes: 901 }),
      }),
    ).resolves.toEqual({ erased: 1, scrubbedCardKeys: [] });
    expect((await repository.findCard({ cardKey: cardKey! }))[0]).toMatchObject({
      erased: true,
      email: "",
      details: {},
      state: null,
      userIds: [first],
    });
  });

  /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
  it("refuses only the erased account when a shared card is tombstoned whole", async () => {
    const first = `user_whole1_${scope}`;
    const second = `user_whole2_${scope}`;
    const inbox = `whole-${scope}@acme.example`;
    const claim = ({ userId, on }: { userId: string; on: string }) =>
      repository.claimCard({
        inbox: on,
        userId,
        email: on,
        newCardKey: keyOf(`w${nanoid(4).toLowerCase()}`),
        at: START,
      });
    const [cardKey] = await claim({ userId: first, on: inbox });
    await claim({ userId: second, on: inbox });
    // Erased by address only: no account to scrub, so the card is tombstoned whole.
    await repository.eraseForPerson({
      userId: null,
      inboxes: [inbox],
      emails: [inbox],
      newCardKeys: () => keyOf(`w${nanoid(4).toLowerCase()}`),
      at: START.add({ minutes: 950 }),
    });
    expect((await repository.findCard({ cardKey: cardKey! }))[0]).toMatchObject({
      erased: true,
      userIds: [],
    });
    const fresh = `whole-fresh-${scope}@acme.example`;
    await expect(claim({ userId: first, on: fresh })).resolves.toHaveLength(1);

    // Erasing an account whose card keeps no other address tombstones it, refusing that one only.
    const lone = `whole-lone-${scope}@acme.example`;
    const [loneKey] = await claim({ userId: first, on: lone });
    await claim({ userId: second, on: lone });
    await repository.keepDetails({
      cardKey: loneKey!,
      eventKey: "w1",
      details: { email: lone, userId: second },
    });
    await repository.eraseForPerson({
      userId: second,
      inboxes: [],
      emails: [lone],
      newCardKeys: () => keyOf(`w${nanoid(4).toLowerCase()}`),
      at: START.add({ minutes: 951 }),
    });
    expect((await repository.findCard({ cardKey: loneKey! }))[0]).toMatchObject({
      erased: true,
      userIds: [second],
    });
    await expect(
      claim({ userId: first, on: `whole-other-${scope}@acme.example` }),
    ).resolves.toHaveLength(1);
  });
});
