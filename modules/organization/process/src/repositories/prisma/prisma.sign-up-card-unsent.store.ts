/**
 * The events a sign-up card's lane still has to receive (ADR-228): kept on the card row when a send
 * failed or with an erasure's scrub, merged guarded on `updatedAt`, and read back for the digest.
 */
import {
  type SignUpCardEventRecordedData,
  signUpCardEventRecordedDataSchema,
} from "@langwatch/organization-contract";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";

import { json, unsentEntriesSchema, unsentSchema } from "./prisma.sign-up-card.mapper.ts";

/** Two writers of one card may merge at once; the loser re-reads and merges again. */
const MERGE_ATTEMPTS = 5;

type Unsent = Record<string, SignUpCardEventRecordedData>;

/** Changes a live card's unsent events, retried when another merge won. */
export async function mergeUnsent({
  prisma,
  cardKey,
  change,
}: {
  prisma: Pick<PrismaClient, "signUpCard">;
  cardKey: string;
  change: (kept: Unsent) => Unsent;
}): Promise<void> {
  for (let attempt = 0; attempt < MERGE_ATTEMPTS; attempt++) {
    const card = await prisma.signUpCard.findUnique({ where: { cardKey } });
    if (!card || card.erasedAt !== null) return;
    const next = change(unsentSchema.parse(card.unsent ?? {}));
    const { count } = await prisma.signUpCard.updateMany({
      where: { cardKey, updatedAt: card.updatedAt, erasedAt: null },
      data: { unsent: Object.keys(next).length > 0 ? json(next) : Prisma.DbNull },
    });
    if (count === 1) return;
  }
  throw new Error(`Sign-up card ${cardKey} lost ${MERGE_ATTEMPTS} unsent merges in a row`);
}

/** Unsent events on live cards, oldest first, at most `limit` cards' worth. */
export async function findUnsentEvents({
  prisma,
  limit,
}: {
  prisma: Pick<PrismaClient, "signUpCard">;
  limit: number;
}): Promise<{ cardKey: string; eventKey: string; data: SignUpCardEventRecordedData }[]> {
  const cards = await prisma.signUpCard.findMany({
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
