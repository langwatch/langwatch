/**
 * Event DATA schemas of the insight pipeline: the portable payloads. The envelopes live in
 * `@langwatch/insight-process`, where the eventing dependency belongs.
 */

import type { Named } from "@langwatch/module";
import { z } from "zod";

import {
  INSIGHT_ACTION_ID_PATTERN,
  INSIGHT_CLICK_ID_PATTERN,
  insightActedKindSchema,
  insightActionSchema,
  insightAudienceSchema,
  insightBoardSchema,
  insightDraftSchema,
  insightFiledViaSchema,
  insightReplaySchema,
  insightSourceSchema,
  insightToneSchema,
  insightTurnSourceSchema,
  MAX_INSIGHT_ACTIONS,
} from "./insight.ts";

/**
 * An insight filed for one person, or with audience "team" for the project. Every field from
 * `replay` on came later, with a default: an old event reads as no window, no pointer, saved from
 * a chat, its filer's, with no key, no action, no draft, one person's and no turn source.
 */
const insightFiledEventDataSchemaDefinition = z.object({
  insightId: z.string().min(1),
  title: z.string(),
  body: z.string(),
  tone: insightToneSchema,
  topic: z.string().nullable(),
  validDays: z.number().int().positive(),
  lwql: z.string().nullable(),
  replay: insightReplaySchema.nullable().default(null),
  source: insightSourceSchema.nullable(),
  board: insightBoardSchema.nullable().default(null),
  filedVia: insightFiledViaSchema.default("chat"),
  /** Whose insight it is. Null only on an event stored before owners: its filer owns it. */
  ownerUserId: z.string().min(1).nullable().default(null),
  /** The person who saved it; null when Langy filed it on a scheduled run. */
  filedByUserId: z.string().nullable(),
  /** The key a later run matches the same finding by; null when it was saved from a chat. */
  findingKey: z.string().min(1).nullable().default(null),
  actions: z.array(insightActionSchema).max(MAX_INSIGHT_ACTIONS).default([]),
  draft: insightDraftSchema.nullable().default(null),
  /** Taken from the filing turn, never from a tool's arguments (ADR-006, decision 12). */
  audience: insightAudienceSchema.default("person"),
  /** The filing turn's source, stamped by the server; null when the turn had none. */
  turnSource: insightTurnSourceSchema.nullable().default(null),
});
export interface InsightFiledEventDataSchema extends Named<
  typeof insightFiledEventDataSchemaDefinition
> {}
export const insightFiledEventDataSchema: InsightFiledEventDataSchema =
  insightFiledEventDataSchemaDefinition;
export type InsightFiledEventData = z.infer<typeof insightFiledEventDataSchema>;

/**
 * A later run found the insight still true: its words, tone, validity, window, source, actions
 * and draft become the run's; id, title, owner and every reader's state stay. An event stored
 * before `tone` or `actions` reads null: it keeps the tone, or the actions and the draft.
 */
const insightRenewedEventDataSchemaDefinition = z.object({
  insightId: z.string().min(1),
  body: z.string(),
  tone: insightToneSchema.nullable().default(null),
  validDays: z.number().int().positive(),
  /** The window the insight's query replays over from now on; null when it keeps no query. */
  replay: insightReplaySchema.nullable(),
  source: insightSourceSchema,
  actions: z.array(insightActionSchema).max(MAX_INSIGHT_ACTIONS).nullable().default(null),
  draft: insightDraftSchema.nullable().default(null),
});
export interface InsightRenewedEventDataSchema extends Named<
  typeof insightRenewedEventDataSchemaDefinition
> {}
export const insightRenewedEventDataSchema: InsightRenewedEventDataSchema =
  insightRenewedEventDataSchemaDefinition;
export type InsightRenewedEventData = z.infer<typeof insightRenewedEventDataSchema>;

/** The owner's act on their insight: seen, marked done, or kept as still relevant. */
const insightReaderEventDataSchemaDefinition = z.object({
  insightId: z.string().min(1),
  userId: z.string().min(1),
});
export interface InsightReaderEventDataSchema extends Named<
  typeof insightReaderEventDataSchemaDefinition
> {}
export const insightReaderEventDataSchema: InsightReaderEventDataSchema =
  insightReaderEventDataSchemaDefinition;
export type InsightReaderEventData = z.infer<typeof insightReaderEventDataSchema>;

/** The owner put the insight out of their Inbox until `until`; keeping it brings it back. */
const insightPostponedEventDataSchemaDefinition = z.object({
  insightId: z.string().min(1),
  userId: z.string().min(1),
  /** Epoch milliseconds. */
  until: z.number().int().positive(),
});
export interface InsightPostponedEventDataSchema extends Named<
  typeof insightPostponedEventDataSchemaDefinition
> {}
export const insightPostponedEventDataSchema: InsightPostponedEventDataSchema =
  insightPostponedEventDataSchemaDefinition;
export type InsightPostponedEventData = z.infer<typeof insightPostponedEventDataSchema>;

/**
 * A member pressed a card's action or sent a comment on it: one event per click, so a member may
 * act more than once and a retried click records once. A press names its action; a comment none.
 */
const insightActedEventDataSchemaDefinition = z
  .object({
    insightId: z.string().min(1),
    userId: z.string().min(1),
    actionId: z.string().regex(INSIGHT_ACTION_ID_PATTERN).nullable(),
    kind: insightActedKindSchema,
    /** The click the press or comment was posted under, as Langy's receipt is keyed. */
    clickId: z.string().regex(INSIGHT_CLICK_ID_PATTERN),
  })
  .refine(({ actionId, kind }) => (kind === "action") === (actionId !== null), {
    path: ["actionId"],
    error: "A press names its action, and a comment names none",
  });
export interface InsightActedEventDataSchema extends Named<
  typeof insightActedEventDataSchemaDefinition
> {}
export const insightActedEventDataSchema: InsightActedEventDataSchema =
  insightActedEventDataSchemaDefinition;
export type InsightActedEventData = z.infer<typeof insightActedEventDataSchema>;
