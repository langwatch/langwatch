/**
 * Erasing a person from the sign-up cards in Prisma (ADR-228 v4): a card other accounts share is
 * scrubbed of them, any other becomes a tombstone in place, and an inbox or account with no card
 * gets one. Runs inside the caller's serializable transaction.
 */
import type { SignUpCardEventRecordedData } from "@langwatch/organization-contract";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";
import { type Instant, toDate } from "@langwatch/time";

import { type ErasedPost, erasedPostsOf } from "../../rules/sign-up-card-notice.rules.ts";
import { scrubAccount, type ScrubOutcome } from "../../rules/sign-up-card-scrub.rules.ts";
import { signUpCardStateSchema } from "../../rules/sign-up-card-state.rules.ts";
import { addressMarkerOf, erasedInboxOf } from "../../rules/sign-up-card.rules.ts";
import {
  erasedPostSchema,
  indexedColumnsOf,
  json,
  readableRows,
  type StoredCard,
  unsentEntriesSchema,
} from "./prisma.sign-up-card.mapper.ts";

type Transaction = Pick<PrismaClient, "signUpCard">;

/** The inbox an account's marker tombstone stands on: never a real inbox. */
const accountMarkerOf = ({ userId }: { userId: string }): string => `account:${userId}`;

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

type StoredForErasure = Pick<StoredCard, "cardKey" | "inbox" | "state" | "slackTs">;

/** Each card in place as a tombstone, keeping a post attempt whose Slack id was never saved. */
async function tombstoneCards({
  transaction,
  cards,
  userId,
  at,
}: {
  transaction: Transaction;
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

/** Scrubs `userId` from each card other accounts share; answers those cards and their addresses. */
async function scrubCards({
  transaction,
  cards,
  userId,
  emails,
  scrubbedEventOf,
}: {
  transaction: Transaction;
  cards: readonly StoredCard[];
  userId: string | null;
  emails: readonly string[];
  scrubbedEventOf: (input: { cardKey: string }) => SignUpCardEventRecordedData;
}): Promise<{ scrubbed: string[]; addresses: string[] }> {
  const scrubbed: string[] = [];
  const addresses: string[] = [];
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
        // The indexed columns follow the state, as a save writes them: the flood never drifts.
        ...indexedColumnsOf(outcome.state),
        userIds: outcome.userIds,
        scrubs: { increment: 1 },
        // Its lane's cleanup, kept with the scrub: sent next, or by the digest run if that fails.
        unsent: json(unsent),
        pendingLineKey: outcome.pendingLineKey,
        scrubbedLineKeys: outcome.scrubbedLineKeys,
      },
    });
    scrubbed.push(card.cardKey);
    addresses.push(...outcome.erasedAddresses);
  }
  return { scrubbed, addresses };
}

/** One person's erasure, inside the caller's transaction; answers the counts and scrubbed cards. */
export async function eraseCards({
  transaction,
  userId,
  inboxes,
  emails,
  newCardKeys,
  scrubbedEventOf,
  at,
}: {
  transaction: Transaction;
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
  const found = await transaction.signUpCard.findMany({ where: { erasedAt: null, OR: either } });
  const { scrubbed: scrubbedCardKeys, addresses } = await scrubCards({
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
  // An address erased off a card that lives on: an event naming exactly it is refused.
  const addressMarkers = [...new Set(addresses)].map((email) => addressMarkerOf({ email }));
  if (fresh.length + addressMarkers.length > 0) {
    await transaction.signUpCard.createMany({
      data: [...fresh, ...addressMarkers].map((inbox) => ({
        cardKey: newCardKeys(),
        userIds: userId ? [userId] : [],
        ...tombstone({ inbox, at }),
      })),
      skipDuplicates: true,
    });
    // A claim committed before these existed left a live card: it goes.
    await transaction.signUpCard.deleteMany({ where: { inbox: { in: fresh }, erasedAt: null } });
  }
  return { erased: cards.length, scrubbedCardKeys };
}

/**
 * Changes a tombstone's erased post: messages its lane failed to remove kept for the retry, or
 * what a run handled forgotten. Inside the caller's serializable transaction, so two runs never
 * lose each other's change.
 */
export async function changeErasedPost({
  transaction,
  cardKey,
  change,
}: {
  transaction: Transaction;
  cardKey: string;
  change: (kept: ErasedPost | null) => ErasedPost[];
}): Promise<void> {
  const card = await transaction.signUpCard.findFirst({
    where: { cardKey, erasedAt: { not: null } },
    select: { erasedPost: true },
  });
  if (!card) return;
  const [next] = change(erasedPostSchema.catch(null).parse(card.erasedPost));
  await transaction.signUpCard.updateMany({
    where: { cardKey, erasedAt: { not: null } },
    data: { erasedPost: next ? json(next) : Prisma.DbNull },
  });
}
