import {
  signUpCardEventRecordedDataSchema,
  type SignUpCardEventRecordedData,
} from "@langwatch/organization-contract";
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

type PrismaSignUpCardDatabase = Pick<PrismaClient, "signUpCard" | "$transaction">;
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

const unsentSchema = z.record(z.string(), signUpCardEventRecordedDataSchema);
const unsentEntriesSchema = z.record(z.string(), z.unknown()).catch({});

/** A tombstone: nothing about the person but the account id, from the moment of erasure. */
const tombstone = ({ inbox, at }: { inbox: string; at: Instant }) => ({
  inbox: erasedInboxOf({ inbox }),
  email: "",
  details: {},
  state: Prisma.DbNull,
  unsent: Prisma.DbNull,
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
  extends PrismaRepository.transactionalFor("SignUpCard")
  implements SignUpCardRepository
{
  private constructor(prisma: PrismaSignUpCardDatabase) {
    super(prisma);
  }

  static create(prisma: PrismaSignUpCardDatabase): PrismaSignUpCardRepository {
    return new PrismaSignUpCardRepository(prisma);
  }

  /** Insert-if-missing and not erased, on the unique inbox; two first events share one key. */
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
    // The tombstone look and the insert are one transaction: a tombstoned inbox or account never
    // gets a row, and a crash in between commits nothing. Erasure still deletes a live card a
    // claim committed before its tombstone landed.
    const claimed = await this.serializableTransaction(async (transaction) => {
      const [inboxErased, accountErased] = await Promise.all([
        transaction.signUpCard.count({ where: { inbox: erasedInboxOf({ inbox }) } }),
        userId ? transaction.signUpCard.count({ where: { userId, erasedAt: { not: null } } }) : 0,
      ]);
      if (inboxErased > 0 || accountErased > 0) return false;
      await transaction.signUpCard.createMany({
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
      return true;
    });
    if (!claimed) return [];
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

  /** A guarded merge on `updatedAt`, as `keepDetails`. */
  async keepUnsent({
    cardKey,
    eventKey,
    data,
  }: {
    cardKey: string;
    eventKey: string;
    data: SignUpCardEventRecordedData;
  }): Promise<void> {
    await this.#mergeUnsent({ cardKey, change: (kept) => ({ ...kept, [eventKey]: data }) });
  }

  async findUnsent({
    limit,
  }: {
    limit: number;
  }): Promise<{ cardKey: string; eventKey: string; data: SignUpCardEventRecordedData }[]> {
    const cards = await this.prisma.signUpCard.findMany({
      where: { unsent: { not: Prisma.DbNull }, erasedAt: null },
      select: { cardKey: true, unsent: true },
      orderBy: { updatedAt: "asc" },
      take: limit,
    });
    // An entry that no longer parses is skipped, never a reason to stall the rest.
    return cards.flatMap(({ cardKey, unsent }) =>
      Object.entries(unsentEntriesSchema.parse(unsent)).flatMap(([eventKey, raw]) => {
        const parsed = signUpCardEventRecordedDataSchema.safeParse(raw);
        return parsed.success ? [{ cardKey, eventKey, data: parsed.data }] : [];
      }),
    );
  }

  async clearUnsent({ cardKey, eventKey }: { cardKey: string; eventKey: string }): Promise<void> {
    await this.#mergeUnsent({
      cardKey,
      change: (kept) =>
        Object.fromEntries(Object.entries(kept).filter(([key]) => key !== eventKey)),
    });
  }

  async #mergeUnsent({
    cardKey,
    change,
  }: {
    cardKey: string;
    change: (
      kept: Record<string, SignUpCardEventRecordedData>,
    ) => Record<string, SignUpCardEventRecordedData>;
  }): Promise<void> {
    for (let attempt = 0; attempt < MERGE_ATTEMPTS; attempt++) {
      const card = await this.prisma.signUpCard.findUnique({ where: { cardKey } });
      if (!card || card.erasedAt !== null) return;
      const next = change(unsentSchema.parse(card.unsent ?? {}));
      const { count } = await this.prisma.signUpCard.updateMany({
        where: { cardKey, updatedAt: card.updatedAt, erasedAt: null },
        data: { unsent: Object.keys(next).length > 0 ? json(next) : Prisma.DbNull },
      });
      if (count === 1) return;
    }
    throw new Error(`Sign-up card ${cardKey} lost ${MERGE_ATTEMPTS} unsent merges in a row`);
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
  }): Promise<boolean> {
    const { count } = await this.prisma.signUpCard.updateMany({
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
    return count === 1;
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
    // Serializable like the claim, so a claim that read no tombstone and an erasure that saw no
    // live card cannot both commit: one is run again and sees the other.
    return this.serializableTransaction(async (transaction) => {
      const cards = await transaction.signUpCard.findMany({
        where: { erasedAt: null, OR: either },
        select: { cardKey: true, inbox: true },
      });
      for (const card of cards) {
        await transaction.signUpCard.updateMany({
          where: { cardKey: card.cardKey },
          data: tombstone({ inbox: card.inbox, at }),
        });
      }
      const covered = new Set(cards.map((card) => card.inbox));
      const fresh = inboxes.filter((inbox) => !covered.has(inbox));
      if (fresh.length > 0) {
        await transaction.signUpCard.createMany({
          data: fresh.map((inbox) => ({
            cardKey: newCardKeys(),
            userId,
            ...tombstone({ inbox, at }),
          })),
          skipDuplicates: true,
        });
        // A claim committed before these existed left a live card: it goes.
        await transaction.signUpCard.deleteMany({
          where: { inbox: { in: fresh }, erasedAt: null },
        });
      }
      return cards.length;
    });
  }

  async deleteCreatedBefore({ before }: { before: Instant }): Promise<number> {
    const { count } = await this.prisma.signUpCard.deleteMany({
      where: { createdAt: { lt: toDate(before) } },
    });
    return count;
  }
}
