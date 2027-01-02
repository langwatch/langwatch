/**
 * The shape a sign-up card is stored in (ADR-228): each event's details on the row, and the folded
 * state its message is drawn from, parsed on every read (p17). The fold is sign-up-card.rules.ts.
 */
import {
  type SignUpCardEventRecordedData,
  signUpCardDoorSchema,
  signUpModelNoAnswerReasonSchema,
  signUpSignalIdSchema,
} from "@langwatch/organization-contract";
import { z } from "zod";

import { verdictSchema } from "./sign-up-card-words.rules.ts";

/** The personal words one event brings, kept on the card row and never in the event. */
export const signUpCardDetailsSchema = z.object({
  email: z.string().min(1),
  companyName: z.string().min(1).optional(),
  organisationName: z.string().min(1).optional(),
  aliasEmail: z.string().min(1).optional(),
  /** The door as the request named it, where the event's own door is coarser (`social`). */
  door: signUpCardDoorSchema.optional(),
  /** The account and organisation the event names: kept here, never in the event (ADR-228 v4). */
  userId: z.string().min(1).optional(),
  organizationId: z.string().min(1).optional(),
  /** The screening the event belongs to: the door's link binds its account to it. */
  screeningId: z.string().min(1).optional(),
  /** Why the model gave no answer: a card held for it says so (ADR-223 v26). */
  modelReason: signUpModelNoAnswerReasonSchema.optional(),
});
export type SignUpCardDetails = z.infer<typeof signUpCardDetailsSchema>;

/** A recorded card event with the details its producer kept for it. */
export type SignUpCardEvent = SignUpCardEventRecordedData &
  Readonly<{ details: SignUpCardDetails }>;

const decidedBySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("rule"), words: z.string().min(1) }),
  z.object({ kind: z.literal("model"), refuseProbability: z.number().min(0).max(1) }),
  z.object({ kind: z.literal("series") }),
  z.object({ kind: z.literal("none") }),
]);

/** One event's verdict and decision, kept so the card can be refolded without some events. */
const moveSchema = z.object({
  key: z.string(),
  word: verdictSchema,
  at: z.number(),
  rank: z.number(),
  userId: z.string().optional(),
  screeningId: z.string().optional(),
  /** Who decided and on what signals; none for a staff decision, which decides nothing. */
  decidedBy: decidedBySchema.optional(),
  signals: z.array(signUpSignalIdSchema).optional(),
});
export type Move = z.infer<typeof moveSchema>;

/** Stored as JSON on the card row and parsed on every read (p17). */
export const signUpCardStateSchema = z.object({
  email: z.string().min(1),
  verdict: z
    .object({
      word: verdictSchema,
      at: z.number(),
      rank: z.number(),
      key: z.string().optional(),
      /** The account the verdict's event named: the review buttons act on it. */
      userId: z.string().optional(),
      /** Its screening: until a link names the account, the card shows no review buttons. */
      screeningId: z.string().optional(),
    })
    .nullable(),
  decidedBy: decidedBySchema,
  /** When and how strongly the shown decision was made, so any order picks the same one. */
  decidedAt: z.object({ at: z.number(), rank: z.number(), key: z.string().optional() }).nullable(),
  doors: z.array(z.object({ door: signUpCardDoorSchema, at: z.number() })),
  company: z
    .object({
      name: z.string(),
      seriesCount: z.number().int(),
      at: z.number(),
      /** Each company's latest measured count, by folded name, so any order shows the same. */
      counts: z.record(z.string(), z.object({ seriesCount: z.number().int(), at: z.number() })),
      /** Each company's name as first seen, by folded name: an erasure picks the chip again. */
      names: z.record(z.string(), z.object({ name: z.string(), at: z.number() })).optional(),
    })
    .nullable(),
  userId: z.string().nullable(),
  /** The account of the event that opened a card with no verdict: its Ops button; null if none. */
  openedFor: z.string().nullable().optional(),
  lines: z.array(z.object({ key: z.string(), at: z.number(), words: z.string() })),
  appliedKeys: z.array(z.string()),
  /** null not shown yet; `held` waits for the flood digest; `digest` went in one; `card` shown. */
  announcement: z.enum(["held", "digest", "card"]).nullable(),
  /** The verdict the webhook fallback last posted, so it posts again only when it changes. */
  postedVerdict: verdictSchema.nullable(),
  signals: z.array(signUpSignalIdSchema).optional(),
  /** When the card last turned shown or held: the flood counts by it, not by when the row began. */
  announcedAt: z.number().optional(),
  /** The event that last turned it shown or held: each hold's own name, for its digest mark. */
  announcedBy: z.string().optional(),
  /** When the bot last tried to post the card, saved before Slack: a crash's look-back window. */
  postingSince: z.number().optional(),
  /** When the bot last tried the pending thread line, saved before Slack: its look-back window. */
  lineSince: z.number().optional(),
  /** The random key Slack's metadata carries; never the card key, gone with the tombstone. */
  messageKey: z.string().optional(),
  /** Every verdict an event moved to, so erasing one account refolds the rest's (v4 bot review). */
  moves: z.array(moveSchema).optional(),
  /** Each linked screening's account, so a screening folded after its link still finds it. */
  links: z.record(z.string(), z.string()).optional(),
});
export type SignUpCardState = z.infer<typeof signUpCardStateSchema>;

/** A card no event has folded into yet, drawn with this address. */
export const blankCardState = ({ email }: { email: string }): SignUpCardState => ({
  email,
  verdict: null,
  decidedBy: { kind: "none" },
  decidedAt: null,
  doors: [],
  company: null,
  userId: null,
  lines: [],
  appliedKeys: [],
  announcement: null,
  postedVerdict: null,
});
