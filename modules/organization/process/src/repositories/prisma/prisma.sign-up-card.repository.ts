import { PrismaRepository } from "@langwatch/prisma-client";
import type { Prisma, PrismaClient } from "@langwatch/prisma-client/generated";
import { fromDate, type Instant, toDate } from "@langwatch/time";
import { z } from "zod";

import {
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
    createdAt: fromDate(card.createdAt),
  };
}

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
    email,
    newCardKey,
    at,
  }: {
    inbox: string;
    email: string;
    newCardKey: string;
    at: Instant;
  }): Promise<string> {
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
    const card = await this.prisma.signUpCard.findUnique({ where: { inbox } });
    if (!card) throw new Error("A sign-up card was claimed and not found");
    return card.cardKey;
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
      if (!card) return;
      const kept = detailsSchema.parse(card.details ?? {});
      if (kept[eventKey]) return;
      const { count } = await this.prisma.signUpCard.updateMany({
        where: { cardKey, updatedAt: card.updatedAt },
        data: { details: json({ ...kept, [eventKey]: details }) },
      });
      if (count === 1) return;
    }
    throw new Error(`Sign-up card details for ${eventKey} lost ${MERGE_ATTEMPTS} merges in a row`);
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
      where: { cardKey },
      data: {
        state: json(state),
        verdict: state.verdict?.word ?? null,
        announcement: state.announcement,
        userId: state.userId,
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
        createdAt: { gte: toDate(since) },
        verdict: { in: REFUSAL_VERDICTS },
        announcement: { not: null },
      },
    });
  }

  async findHeld({ limit }: { limit: number }): Promise<SignUpCardRow[]> {
    const cards = await this.prisma.signUpCard.findMany({
      where: { announcement: "held" },
      orderBy: { createdAt: "asc" },
      take: limit,
    });
    return cards.map(rowOf).filter((row) => row.state !== null && isRefusal(row.state));
  }

  async deleteForPerson({
    userId,
    inbox,
  }: {
    userId: string | null;
    inbox: string | null;
  }): Promise<number> {
    const either = [...(userId ? [{ userId }] : []), ...(inbox ? [{ inbox }] : [])];
    if (either.length === 0) return 0;
    const { count } = await this.prisma.signUpCard.deleteMany({ where: { OR: either } });
    return count;
  }

  async deleteCreatedBefore({ before }: { before: Instant }): Promise<number> {
    const { count } = await this.prisma.signUpCard.deleteMany({
      where: { createdAt: { lt: toDate(before) } },
    });
    return count;
  }
}
