import {
  signUpCardEventRecordedDataSchema,
  type SignUpCardEventRecordedData,
} from "@langwatch/organization-contract";
import { PrismaRepository } from "@langwatch/prisma-client";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";
import { fromDate, type Instant, toDate } from "@langwatch/time";
import { z } from "zod";

import { erasedPostsOf } from "../../rules/sign-up-card-notice.rules.ts";
import { scrubAccount, type ScrubOutcome } from "../../rules/sign-up-card-scrub.rules.ts";
import {
  type SignUpCardDetails,
  signUpCardDetailsSchema,
  type SignUpCardState,
  signUpCardStateSchema,
} from "../../rules/sign-up-card-state.rules.ts";
import { detailsAfter, erasedInboxOf, isRefusal } from "../../rules/sign-up-card.rules.ts";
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
    userIds: card.userIds,
    scrubbedLineKeys: card.scrubbedLineKeys,
    scrubs: card.scrubs,
    erased: card.erasedAt !== null,
    erasedPost: erasedPostSchema.catch(null).parse(card.erasedPost),
    createdAt: fromDate(card.createdAt),
  };
}

function readableRows(card: StoredCard): SignUpCardRow[] {
  try {
    return [rowOf(card)];
  } catch {
    return [];
  }
}

/** The inbox an account's marker tombstone stands on: never a real inbox. */
const accountMarkerOf = ({ userId }: { userId: string }): string => `account:${userId}`;

const erasedPostSchema = z
  .object({
    search: z.object({ messageKey: z.string(), postingSince: z.number() }).nullable(),
    leftovers: z.array(z.object({ channel: z.string(), ts: z.string() })),
  })
  .nullable();

const unsentSchema = z.record(z.string(), signUpCardEventRecordedDataSchema);
const unsentEntriesSchema = z.record(z.string(), z.unknown()).catch({});

/** A tombstone: nothing about the person but the account id, from the moment of erasure. */
const tombstone = ({ inbox, at }: { inbox: string; at: Instant }) => ({
  inbox: erasedInboxOf({ inbox }),
  email: "",
  details: {},
  state: Prisma.DbNull,
  unsent: Prisma.DbNull,
  erasedPost: Prisma.DbNull,
  verdict: null,
  announcement: null,
  postedLineKeys: [],
  scrubbedLineKeys: [],
  pendingLineKey: null,
  slackChannel: null,
  slackTs: null,
  erasedAt: toDate(at),
  createdAt: toDate(at),
});

/** Fault-test hooks inside a claim's transaction; production passes none. */
type ClaimSeams = Readonly<{
  afterTombstoneCheck?: () => Promise<void>;
  afterInsert?: () => Promise<void>;
}>;

type StoredForErasure = Pick<StoredCard, "cardKey" | "inbox" | "state" | "slackTs">;

/** Each card in place as a tombstone, keeping a post attempt whose Slack id was never saved. */
async function tombstoneCards({
  transaction,
  cards,
  userId,
  at,
}: {
  transaction: Pick<PrismaClient, "signUpCard">;
  cards: readonly StoredForErasure[];
  userId: string | null;
  at: Instant;
}): Promise<void> {
  for (const card of cards) {
    // A state this release cannot read keeps no post to clean up; it never blocks the erasure.
    const parsed = signUpCardStateSchema.safeParse(card.state);
    const state = parsed.success ? parsed.data : null;
    const [erasedPost] = erasedPostsOf({ state, slackTs: card.slackTs });
    await transaction.signUpCard.updateMany({
      where: { cardKey: card.cardKey },
      data: {
        ...tombstone({ inbox: card.inbox, at }),
        // Only the erased account: the others on a shared card stay free to sign up.
        userIds: userId ? [userId] : [],
        ...(erasedPost ? { erasedPost } : {}),
      },
    });
  }
}

/** Scrubs `userId` from each card other accounts share; answers the cards it scrubbed. */
async function scrubCards({
  transaction,
  cards,
  userId,
  emails,
  scrubbedEventOf,
}: {
  transaction: Pick<PrismaClient, "signUpCard">;
  cards: readonly StoredCard[];
  userId: string | null;
  emails: readonly string[];
  scrubbedEventOf: (input: { cardKey: string }) => SignUpCardEventRecordedData;
}): Promise<string[]> {
  const scrubbed: string[] = [];
  for (const card of cards) {
    // A card this release cannot read is tombstoned whole; it never blocks the erasure.
    const [row] = readableRows(card);
    const outcome: ScrubOutcome = row
      ? scrubAccount({ card: row, userId, emails })
      : { kind: "tombstone" };
    if (outcome.kind !== "scrub") continue;
    const cleanup = scrubbedEventOf({ cardKey: card.cardKey });
    const unsent = { ...unsentEntriesSchema.parse(card.unsent ?? {}), [cleanup.eventKey]: cleanup };
    await transaction.signUpCard.updateMany({
      where: { cardKey: card.cardKey },
      data: {
        email: outcome.email,
        details: json(outcome.details),
        state: json(outcome.state),
        userIds: outcome.userIds,
        scrubs: { increment: 1 },
        // Its lane's cleanup, kept with the scrub: sent next, or by the digest run if that fails.
        unsent: json(unsent),
        pendingLineKey: outcome.pendingLineKey,
        scrubbedLineKeys: outcome.scrubbedLineKeys,
      },
    });
    scrubbed.push(card.cardKey);
  }
  return scrubbed;
}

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
  const refused = userId
    ? await transaction.signUpCard.count({
        where: { userIds: { has: userId }, erasedAt: { not: null } },
      })
    : 0;
  if (refused > 0) return "refused";
  const next = detailsAfter({ kept: merged[eventKey], details });
  if (next === null) return "kept";
  const { count } = await transaction.signUpCard.updateMany({
    where: { cardKey, updatedAt: card.updatedAt, erasedAt: null },
    data: {
      details: json({ ...merged, [eventKey]: next }),
      // The account, at once: erasure finds the card by it before the card's lane runs.
      ...(userId && !card.userIds.includes(userId) ? { userIds: { push: userId } } : {}),
    },
  });
  return count === 1 ? "kept" : "lost";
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
        transaction.signUpCard.count({ where: { inbox: erasedInboxOf({ inbox }) } }),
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
      if (userId) {
        // Every account on the inbox is linked: erasing one finds the card (ADR-228 v4).
        await transaction.signUpCard.updateMany({
          where: { inbox, erasedAt: null, NOT: { userIds: { has: userId } } },
          data: { userIds: { push: userId } },
        });
      }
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
    await this.#mergeUnsent({ cardKey, change: (kept) => ({ ...kept, [eventKey]: data }) });
  }

  async keepLeftovers({
    cardKey,
    refs,
  }: {
    cardKey: string;
    refs: readonly { channel: string; ts: string }[];
  }): Promise<void> {
    const card = await this.prisma.signUpCard.findFirst({
      where: { cardKey, erasedAt: { not: null } },
      select: { erasedPost: true },
    });
    if (!card) return;
    const kept = erasedPostSchema.catch(null).parse(card.erasedPost);
    const erasedPost = {
      search: kept?.search ?? null,
      leftovers: [...(kept?.leftovers ?? []), ...refs],
    };
    await this.prisma.signUpCard.updateMany({
      where: { cardKey, erasedAt: { not: null } },
      data: { erasedPost: json(erasedPost) },
    });
  }

  async clearErasedPost({ cardKey }: { cardKey: string }): Promise<void> {
    await this.prisma.signUpCard.updateMany({
      where: { cardKey },
      data: { erasedPost: Prisma.DbNull },
    });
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
        verdict: state.verdict?.word ?? null,
        announcement: state.announcement,
        announcedAt: state.announcedAt === undefined ? null : new Date(state.announcedAt),
        postedLineKeys: [...postedLineKeys],
        pendingLineKey,
        slackChannel,
        slackTs,
      },
    });
    if (count === 1) return true;
    const live = await this.prisma.signUpCard.count({ where: { cardKey, erasedAt: null } });
    if (live > 0)
      throw new Error(`Sign-up card ${cardKey} was scrubbed since its lane read it; retry`);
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
    const either = [
      ...(userId ? [{ userIds: { has: userId } }] : []),
      ...(inboxes.length > 0 ? [{ inbox: { in: [...inboxes] } }] : []),
    ];
    if (either.length === 0) return { erased: 0, scrubbedCardKeys: [] };
    // Serializable like the claim, so a claim that read no tombstone and an erasure that saw no
    // live card cannot both commit: one is run again and sees the other.
    return this.serializableTransaction(async (transaction) => {
      const found = await transaction.signUpCard.findMany({
        where: { erasedAt: null, OR: either },
      });
      const scrubbedCardKeys = await scrubCards({
        transaction,
        cards: found,
        userId,
        emails,
        scrubbedEventOf,
      });
      const cards = found.filter((card) => !scrubbedCardKeys.includes(card.cardKey));
      await tombstoneCards({ transaction, cards, userId, at });
      // An account no tombstone refuses yet gets a marker, so a later claim for it is refused.
      const refused = userId
        ? (await transaction.signUpCard.count({
            where: { userIds: { has: userId }, erasedAt: { not: null } },
          })) > 0
        : true;
      const markers = userId && !refused ? [accountMarkerOf({ userId })] : [];
      const covered = new Set(found.map((card) => card.inbox));
      const fresh = [...inboxes.filter((inbox) => !covered.has(inbox)), ...markers];
      if (fresh.length > 0) {
        await transaction.signUpCard.createMany({
          data: fresh.map((inbox) => ({
            cardKey: newCardKeys(),
            userIds: userId ? [userId] : [],
            ...tombstone({ inbox, at }),
          })),
          skipDuplicates: true,
        });
        // A claim committed before these existed left a live card: it goes.
        await transaction.signUpCard.deleteMany({
          where: { inbox: { in: fresh }, erasedAt: null },
        });
      }
      return { erased: cards.length, scrubbedCardKeys };
    });
  }

  async deleteCreatedBefore({ before }: { before: Instant }): Promise<number> {
    const { count } = await this.prisma.signUpCard.deleteMany({
      where: { createdAt: { lt: toDate(before) } },
    });
    return count;
  }
}
