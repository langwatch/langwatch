import { PrismaRepository } from "@langwatch/prisma-client";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";
import { fromDate, type Instant, toDate } from "@langwatch/time";
import { z } from "zod";

import {
  erasedInboxOf,
  isRefusal,
  type SignUpCardDetails,
  signUpCardDetailsSchema,
  type SignUpCardState,
  signUpCardStateSchema,
} from "../../rules/sign-up-card.rules.ts";
import type { SignUpCardRepository, SignUpCardRow } from "../sign-up-card.repository.ts";

type PrismaSignUpCardDatabase = Pick<PrismaClient, "signUpCard">;
type StoredCard = Awaited<ReturnType<PrismaClient["signUpCard"]["findMany"]>>[number];

const REFUSAL_VERDICTS = ["refused", "would_be_refused"];
/** Two producers of one card may keep details at once; the loser re-reads and merges again. */
const MERGE_ATTEMPTS = 5;
const detailsSchema = z.record(z.string(), signUpCardDetailsSchema);

const json = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value));

function rowOf(card: StoredCard): SignUpCardRow {
  return {
    cardKey: card.cardKey,
    inbox: card.inbox,
    email: card.email,
    details: detailsSchema.parse(card.details ?? {}),
    state: card.state === null ? null : signUpCardStateSchema.parse(card.state),
    postedLineKeys: card.postedLineKeys,
    pendingLineKey: card.pendingLineKey,
    slackChannel: card.slackChannel,
    slackTs: card.slackTs,
    userId: card.userId,
    erased: card.erasedAt !== null,
    createdAt: fromDate(card.createdAt),
  };
}

/** A tombstone: nothing about the person but the account id, from the moment of erasure. */
const tombstone = ({ inbox, at }: { inbox: string; at: Instant }) => ({
  inbox: erasedInboxOf({ inbox }),
  email: "",
  details: {},
  state: Prisma.DbNull,
  verdict: null,
  announcement: null,
  postedLineKeys: [],
  pendingLineKey: null,
  slackChannel: null,
  slackTs: null,
  erasedAt: toDate(at),
  createdAt: toDate(at),
});

export class PrismaSignUpCardRepository
  extends PrismaRepository.for("SignUpCard")
  implements SignUpCardRepository
{
  private constructor(prisma: PrismaSignUpCardDatabase) {
    super(prisma);
  }

  static create(prisma: PrismaSignUpCardDatabase): PrismaSignUpCardRepository {
    return new PrismaSignUpCardRepository(prisma);
  }

  /** Insert-if-missing on the unique inbox, then one read: two first events share one key. */
  async claimCard({
    inbox,
    userId,
    email,
    newCardKey,
    at,
  }: {
    inbox: string;
    userId: string | null;
    email: string;
    newCardKey: string;
    at: Instant;
  }): Promise<string[]> {
    // Insert first, then look for a tombstone: an erasure in between either tombstones this row
    // or is found by the look, so no live card outlives it.
    await this.prisma.signUpCard.createMany({
      data: [
        {
          cardKey: newCardKey,
          inbox,
          email,
          details: {},
          postedLineKeys: [],
          createdAt: toDate(at),
        },
      ],
      skipDuplicates: true,
    });
    const [inboxErased, accountErased] = await Promise.all([
      this.prisma.signUpCard.count({ where: { inbox: erasedInboxOf({ inbox }) } }),
      userId ? this.prisma.signUpCard.count({ where: { userId, erasedAt: { not: null } } }) : 0,
    ]);
    if (inboxErased > 0 || accountErased > 0) {
      await this.prisma.signUpCard.deleteMany({
        where: { inbox, erasedAt: null, ...(inboxErased > 0 ? {} : { cardKey: newCardKey }) },
      });
      return [];
    }
    // Gone by now: an erasure renamed it between the insert and this read.
    const card = await this.prisma.signUpCard.findUnique({ where: { inbox } });
    return card ? [card.cardKey] : [];
  }

  /** A guarded merge on `updatedAt`, retried when another merge won. */
  async keepDetails({
    cardKey,
    eventKey,
    details,
  }: {
    cardKey: string;
    eventKey: string;
    details: SignUpCardDetails;
  }): Promise<void> {
    for (let attempt = 0; attempt < MERGE_ATTEMPTS; attempt++) {
      const card = await this.prisma.signUpCard.findUnique({ where: { cardKey } });
      if (!card || card.erasedAt !== null) return;
      const kept = detailsSchema.parse(card.details ?? {});
      if (kept[eventKey]) return;
      const { count } = await this.prisma.signUpCard.updateMany({
        where: { cardKey, updatedAt: card.updatedAt, erasedAt: null },
        data: {
          details: json({ ...kept, [eventKey]: details }),
          // The account, at once: erasure finds the card by it before the card's lane runs.
          ...(details.userId && card.userId === null ? { userId: details.userId } : {}),
        },
      });
      if (count === 1) return;
    }
    throw new Error(`Sign-up card details for ${eventKey} lost ${MERGE_ATTEMPTS} merges in a row`);
  }

  async findLiveCardKeys({ inbox }: { inbox: string }): Promise<string[]> {
    const cards = await this.prisma.signUpCard.findMany({
      where: { inbox, erasedAt: null },
      select: { cardKey: true },
    });
    return cards.map((card) => card.cardKey);
  }

  async findCard({ cardKey }: { cardKey: string }): Promise<SignUpCardRow[]> {
    const card = await this.prisma.signUpCard.findUnique({ where: { cardKey } });
    return card ? [rowOf(card)] : [];
  }

  async save({
    cardKey,
    state,
    postedLineKeys,
    pendingLineKey,
    slackChannel,
    slackTs,
  }: {
    cardKey: string;
    state: SignUpCardState;
    postedLineKeys: readonly string[];
    pendingLineKey: string | null;
    slackChannel: string | null;
    slackTs: string | null;
  }): Promise<void> {
    await this.prisma.signUpCard.updateMany({
      where: { cardKey, erasedAt: null },
      data: {
        state: json(state),
        verdict: state.verdict?.word ?? null,
        announcement: state.announcement,
        announcedAt: state.announcedAt === undefined ? null : new Date(state.announcedAt),
        // A state that has not seen the account yet never clears the link `keepDetails` wrote.
        ...(state.userId ? { userId: state.userId } : {}),
        postedLineKeys: [...postedLineKeys],
        pendingLineKey,
        slackChannel,
        slackTs,
      },
    });
  }

  async countRefusalsShownSince({ since }: { since: Instant }): Promise<number> {
    return this.prisma.signUpCard.count({
      where: {
        announcedAt: { gte: toDate(since) },
        verdict: { in: REFUSAL_VERDICTS },
        announcement: { not: null },
      },
    });
  }

  async findHeld({ limit }: { limit: number }): Promise<SignUpCardRow[]> {
    const cards = await this.prisma.signUpCard.findMany({
      // Refusals only, before the limit: a held card staff accepted since never takes a slot.
      where: { announcement: "held", verdict: { in: REFUSAL_VERDICTS } },
      orderBy: { createdAt: "asc" },
      take: limit,
    });
    return cards.map(rowOf).filter((row) => row.state !== null && isRefusal(row.state));
  }

  /** Each matching card becomes a tombstone in place; an inbox with none gets a fresh one. */
  async eraseForPerson({
    userId,
    inboxes,
    newCardKeys,
    at,
  }: {
    userId: string | null;
    inboxes: readonly string[];
    newCardKeys: () => string;
    at: Instant;
  }): Promise<number> {
    const either = [
      ...(userId ? [{ userId }] : []),
      ...(inboxes.length > 0 ? [{ inbox: { in: [...inboxes] } }] : []),
    ];
    if (either.length === 0) return 0;
    const cards = await this.prisma.signUpCard.findMany({
      where: { erasedAt: null, OR: either },
      select: { cardKey: true, inbox: true },
    });
    for (const card of cards) {
      await this.prisma.signUpCard.updateMany({
        where: { cardKey: card.cardKey },
        data: tombstone({ inbox: card.inbox, at }),
      });
    }
    const covered = new Set(cards.map((card) => card.inbox));
    const fresh = inboxes.filter((inbox) => !covered.has(inbox));
    if (fresh.length > 0) {
      await this.prisma.signUpCard.createMany({
        data: fresh.map((inbox) => ({
          cardKey: newCardKeys(),
          userId,
          ...tombstone({ inbox, at }),
        })),
        skipDuplicates: true,
      });
      // A claim that passed its tombstone look before these existed left a live card: it goes.
      await this.prisma.signUpCard.deleteMany({ where: { inbox: { in: fresh }, erasedAt: null } });
    }
    return cards.length;
  }

  async deleteCreatedBefore({ before }: { before: Instant }): Promise<number> {
    const { count } = await this.prisma.signUpCard.deleteMany({
      where: { createdAt: { lt: toDate(before) } },
    });
    return count;
  }
}
