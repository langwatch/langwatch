import type { SignUpCardEventRecordedData } from "@langwatch/organization-contract";
import { SignUpCardError } from "@langwatch/organization-contract/sign-up-card.errors";
import { PrismaRepository } from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { type Instant, toDate } from "@langwatch/time";

import {
  type ErasedPost,
  erasedPostsAfter,
  withLeftovers,
} from "../../rules/sign-up-card-notice.rules.ts";
import type { SignUpCardDetails, SignUpCardState } from "../../rules/sign-up-card-state.rules.ts";
import {
  addressMarkerOf,
  claimDetailsKeyOf,
  detailsAfter,
  erasedInboxOf,
  isRefusal,
} from "../../rules/sign-up-card.rules.ts";
import { type SignUpCardRepository, type SignUpCardRow } from "../sign-up-card.repository.ts";
import { changeErasedPost, eraseCards } from "./prisma.sign-up-card-erasure.store.ts";
import { findUnsentEvents, mergeUnsent } from "./prisma.sign-up-card-unsent.store.ts";
import {
  detailsSchema,
  indexedColumnsOf,
  json,
  REFUSAL_VERDICTS,
  rowOf,
} from "./prisma.sign-up-card.mapper.ts";

type PrismaSignUpCardDatabase = Pick<PrismaClient, "signUpCard" | "$transaction">;

/** Two producers of one card may keep details at once; the loser re-reads and merges again. */
const MERGE_ATTEMPTS = 5;
/** Fault-test hooks inside a claim's transaction; production passes none. */
type ClaimSeams = Readonly<{
  afterTombstoneCheck?: () => Promise<void>;
  afterInsert?: () => Promise<void>;
}>;

/** One guarded merge of an event's details; "lost" when another merge won. */
async function mergeDetails({
  transaction,
  cardKey,
  eventKey,
  details,
}: {
  transaction: Pick<PrismaClient, "signUpCard">;
  cardKey: string;
  eventKey: string;
  details: SignUpCardDetails;
}): Promise<"kept" | "refused" | "lost"> {
  const card = await transaction.signUpCard.findUnique({ where: { cardKey } });
  // Erased or swept since the claim: nothing to keep, so nothing is sent.
  if (!card || card.erasedAt !== null) return "refused";
  const merged = detailsSchema.parse(card.details ?? {});
  const { userId } = details;
  // An erased account, or an address erased off a card that lives on, brings nothing back.
  const markers = [details.email, details.aliasEmail].flatMap((email) =>
    email === undefined ? [] : [erasedInboxOf({ inbox: addressMarkerOf({ email }) })],
  );
  // Two looks, each on its own index: an OR across them would scan, and lock, the whole table.
  const [addressErased, accountErased] = await Promise.all([
    markers.length > 0 ? transaction.signUpCard.count({ where: { inbox: { in: markers } } }) : 0,
    userId
      ? transaction.signUpCard.count({
          where: { userIds: { has: userId }, erasedAt: { not: null } },
        })
      : 0,
  ]);
  if (addressErased > 0 || accountErased > 0) return "refused";
  const next = detailsAfter({ kept: merged[eventKey], details });
  if (!next.changed) return "kept";
  const { count } = await transaction.signUpCard.updateMany({
    where: { cardKey, updatedAt: card.updatedAt, erasedAt: null },
    data: {
      details: json({ ...merged, [eventKey]: next.details }),
      // The account, at once: erasure finds the card by it before the card's lane runs.
      ...(userId && !card.userIds.includes(userId) ? { userIds: { push: userId } } : {}),
    },
  });
  return count === 1 ? "kept" : "lost";
}

/**
 * Every account on the inbox is linked, with its address, in the claim's own transaction: erasing
 * another account finds the card and keeps it live for this one (ADR-228 v4).
 */
async function linkClaim({
  transaction,
  inbox,
  userId,
  email,
}: {
  transaction: Pick<PrismaClient, "signUpCard">;
  inbox: string;
  userId: string;
  email: string;
}): Promise<void> {
  const card = await transaction.signUpCard.findFirst({ where: { inbox, erasedAt: null } });
  if (!card) return;
  const details = detailsSchema.parse(card.details ?? {});
  const key = claimDetailsKeyOf({ userId });
  const linked = card.userIds.includes(userId);
  if (linked && details[key]) return;
  await transaction.signUpCard.update({
    where: { cardKey: card.cardKey },
    data: {
      details: json({ ...details, [key]: details[key] ?? { email, userId } }),
      ...(linked ? {} : { userIds: { push: userId } }),
    },
  });
}

export class PrismaSignUpCardRepository
  extends PrismaRepository.transactionalFor("SignUpCard")
  implements SignUpCardRepository
{
  private constructor(
    prisma: PrismaSignUpCardDatabase,
    private readonly seams: ClaimSeams,
  ) {
    super(prisma);
  }

  /** `seams` are for the fault tests only: they run inside a claim's transaction. */
  static create(
    prisma: PrismaSignUpCardDatabase,
    seams: ClaimSeams = {},
  ): PrismaSignUpCardRepository {
    return new PrismaSignUpCardRepository(prisma, seams);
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
    // The tombstone look, the insert and the account link are one serializable transaction, as
    // erasure is: a tombstoned inbox or account never gets a row, a crash in between commits
    // nothing, and a claim racing an erasure is run again and sees its tombstone.
    const claimed = await this.serializableTransaction(async (transaction) => {
      const [inboxErased, accountErased] = await Promise.all([
        transaction.signUpCard.count({
          where: {
            inbox: {
              in: [erasedInboxOf({ inbox }), erasedInboxOf({ inbox: addressMarkerOf({ email }) })],
            },
          },
        }),
        userId
          ? transaction.signUpCard.count({
              where: { userIds: { has: userId }, erasedAt: { not: null } },
            })
          : 0,
      ]);
      if (inboxErased > 0 || accountErased > 0) return false;
      await this.seams.afterTombstoneCheck?.();
      await transaction.signUpCard.createMany({
        data: [
          {
            cardKey: newCardKey,
            inbox,
            email,
            userIds: userId ? [userId] : [],
            details: {},
            postedLineKeys: [],
            createdAt: toDate(at),
          },
        ],
        skipDuplicates: true,
      });
      if (userId) await linkClaim({ transaction, inbox, userId, email });
      await this.seams.afterInsert?.();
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
  }): Promise<boolean> {
    for (let attempt = 0; attempt < MERGE_ATTEMPTS; attempt++) {
      // Serializable like erasure: details never bring back an account erased meanwhile.
      const outcome = await this.serializableTransaction((transaction) =>
        mergeDetails({ transaction, cardKey, eventKey, details }),
      );
      if (outcome !== "lost") return outcome === "kept";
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
    await mergeUnsent({
      prisma: this.prisma,
      cardKey,
      change: (kept) => ({ ...kept, [eventKey]: data }),
    });
  }

  async keepLeftovers({
    cardKey,
    refs,
  }: {
    cardKey: string;
    refs: readonly { channel: string; ts: string }[];
  }): Promise<void> {
    await this.serializableTransaction((transaction) =>
      changeErasedPost({ transaction, cardKey, change: (kept) => [withLeftovers({ kept, refs })] }),
    );
  }

  async clearErasedPost({
    cardKey,
    handled,
  }: {
    cardKey: string;
    handled: ErasedPost;
  }): Promise<void> {
    await this.serializableTransaction((transaction) =>
      changeErasedPost({
        transaction,
        cardKey,
        change: (kept) => erasedPostsAfter({ kept, handled }),
      }),
    );
  }

  async findUnsent({
    limit,
  }: {
    limit: number;
  }): Promise<{ cardKey: string; eventKey: string; data: SignUpCardEventRecordedData }[]> {
    return findUnsentEvents({ prisma: this.prisma, limit });
  }

  async clearUnsent({ cardKey, eventKey }: { cardKey: string; eventKey: string }): Promise<void> {
    await mergeUnsent({
      prisma: this.prisma,
      cardKey,
      change: (kept) =>
        Object.fromEntries(Object.entries(kept).filter(([key]) => key !== eventKey)),
    });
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
    scrubs,
  }: {
    cardKey: string;
    state: SignUpCardState;
    postedLineKeys: readonly string[];
    pendingLineKey: string | null;
    slackChannel: string | null;
    slackTs: string | null;
    scrubs: number;
  }): Promise<boolean> {
    const { count } = await this.prisma.signUpCard.updateMany({
      // Guarded on the scrub the lane read: a run from before a scrub never writes its state back.
      where: { cardKey, erasedAt: null, scrubs },
      data: {
        state: json(state),
        ...indexedColumnsOf(state),
        postedLineKeys: [...postedLineKeys],
        pendingLineKey,
        slackChannel,
        slackTs,
      },
    });
    if (count === 1) return true;
    const live = await this.prisma.signUpCard.count({ where: { cardKey, erasedAt: null } });
    if (live > 0) throw SignUpCardError.scrubbedSinceRead({ cardKey });
    return false;
  }

  async clearScrubbed({
    cardKey,
    lineKeys,
  }: {
    cardKey: string;
    lineKeys: readonly string[];
  }): Promise<void> {
    await this.serializableTransaction(async (transaction) => {
      const card = await transaction.signUpCard.findFirst({
        where: { cardKey, erasedAt: null },
        select: { postedLineKeys: true, scrubbedLineKeys: true },
      });
      if (!card) return;
      await transaction.signUpCard.updateMany({
        where: { cardKey, erasedAt: null },
        data: {
          postedLineKeys: card.postedLineKeys.filter((key) => !lineKeys.includes(key)),
          scrubbedLineKeys: card.scrubbedLineKeys.filter((key) => !lineKeys.includes(key)),
        },
      });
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

  /**
   * A card other accounts share is scrubbed of this one; any other matching card becomes a
   * tombstone in place; an inbox with none gets a fresh one.
   */
  async eraseForPerson({
    userId,
    inboxes,
    emails,
    newCardKeys,
    scrubbedEventOf,
    at,
  }: {
    userId: string | null;
    inboxes: readonly string[];
    emails: readonly string[];
    newCardKeys: () => string;
    scrubbedEventOf: (input: { cardKey: string }) => SignUpCardEventRecordedData;
    at: Instant;
  }): Promise<{ erased: number; scrubbedCardKeys: string[] }> {
    // Serializable like the claim, so a claim that read no tombstone and an erasure that saw no
    // live card cannot both commit: one is run again and sees the other.
    return this.serializableTransaction((transaction) =>
      eraseCards({ transaction, userId, inboxes, emails, newCardKeys, scrubbedEventOf, at }),
    );
  }

  async deleteCreatedBefore({ before }: { before: Instant }): Promise<number> {
    const { count } = await this.prisma.signUpCard.deleteMany({
      where: { createdAt: { lt: toDate(before) } },
    });
    return count;
  }
}
