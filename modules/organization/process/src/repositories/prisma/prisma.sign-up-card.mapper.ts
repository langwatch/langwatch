/**
 * The sign-up card row as Prisma stores it (ADR-228): parsed on every read (p17), and the indexed
 * columns the flood count and the digest query, written from the state by every write path.
 */
import { signUpCardEventRecordedDataSchema } from "@langwatch/organization-contract";
import type { Prisma, PrismaClient } from "@langwatch/prisma-client/generated";
import { fromDate } from "@langwatch/time";
import { z } from "zod";

import {
  signUpCardDetailsSchema,
  type SignUpCardState,
  signUpCardStateSchema,
} from "../../rules/sign-up-card-state.rules.ts";
import type { SignUpCardRow } from "../sign-up-card.repository.ts";

export type StoredCard = Awaited<ReturnType<PrismaClient["signUpCard"]["findMany"]>>[number];

export const REFUSAL_VERDICTS = ["refused", "would_be_refused"];
export const detailsSchema = z.record(z.string(), signUpCardDetailsSchema);
export const unsentSchema = z.record(z.string(), signUpCardEventRecordedDataSchema);
export const unsentEntriesSchema = z.record(z.string(), z.unknown()).catch({});

export const json = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value));

export const erasedPostSchema = z
  .object({
    search: z.object({ messageKey: z.string(), postingSince: z.number() }).nullable(),
    leftovers: z.array(z.object({ channel: z.string(), ts: z.string() })),
  })
  .nullable();

/** The columns read without the state: the same from every write, so the reads never drift. */
export const indexedColumnsOf = (
  state: SignUpCardState,
): {
  verdict: string | null;
  announcement: SignUpCardState["announcement"];
  announcedAt: Date | null;
} => ({
  verdict: state.verdict?.word ?? null,
  announcement: state.announcement,
  announcedAt: state.announcedAt === undefined ? null : new Date(state.announcedAt),
});

export function rowOf(card: StoredCard): SignUpCardRow {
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

export function readableRows(card: StoredCard): SignUpCardRow[] {
  try {
    return [rowOf(card)];
  } catch {
    return [];
  }
}
