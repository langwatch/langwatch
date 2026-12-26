/**
 * What one run records as it goes. None of the seven carries judged text: a page
 * event carries counts and a cursor, so a hundred thousand rows is a couple of
 * hundred events. @see modules/instant-eval/specs/instant-eval-pipeline.feature
 */

import type { Named } from "@langwatch/module";
import { z } from "zod";

import {
  INSTANT_EVAL_EVENT_TYPES,
  INSTANT_EVAL_EVENT_VERSIONS,
  INSTANT_EVAL_OUTCOMES,
} from "./instant-eval-event.constants.ts";

/** Portable event envelope owned by Instant Evals; Eventing consumes it structurally. */
const instantEvalEventSchemaDefinition = z.object({
  id: z.string(),
  aggregateId: z.string(),
  aggregateType: z.string().trim().min(1),
  tenantId: z.string().trim().min(1).brand<"TenantId">(),
  createdAt: z.number().int().nonnegative(),
  occurredAt: z.number().int().nonnegative(),
  type: z.string().trim().min(1),
  version: z.string().date(),
  data: z.unknown(),
  metadata: z.object({ processingTraceparent: z.string().optional() }).passthrough().optional(),
  idempotencyKey: z.string().optional(),
});
export interface InstantEvalEventSchema extends Named<typeof instantEvalEventSchemaDefinition> {}
export const instantEvalEventSchema: InstantEvalEventSchema = instantEvalEventSchemaDefinition;

/** The run's whole definition, so the log holds what was asked. */
const instantEvalRequestedEventDataSchemaDefinition = z.object({
  runId: z.string().min(1),
  /** What the caller called the run, or null when they named nothing. */
  name: z.string().nullable(),
  /** The statement, exactly as submitted. */
  sql: z.string().min(1),
  parameters: z.record(z.string(), z.unknown()),
  /** The eval functions the statement projects, derived from it at creation. */
  questions: z.array(z.object({ id: z.string(), kind: z.string() }).passthrough()),
  rowLimit: z.number().int().positive(),
  /**
   * The run's frozen cost ceiling in nano-USD, set only on a run created routed (ADR-190
   * decision 14). Absent means unrouted, which is every run created before it.
   */
  routedCeilingNanoUsd: z.number().int().positive().optional(),
});
export interface InstantEvalRequestedEventDataSchema extends Named<
  typeof instantEvalRequestedEventDataSchemaDefinition
> {}
export const instantEvalRequestedEventDataSchema: InstantEvalRequestedEventDataSchema =
  instantEvalRequestedEventDataSchemaDefinition;
export type InstantEvalRequestedEventData = z.infer<typeof instantEvalRequestedEventDataSchema>;

const instantEvalRequestedEventSchemaDefinition = z.object({
  ...instantEvalEventSchema.shape,
  type: z.literal(INSTANT_EVAL_EVENT_TYPES.REQUESTED),
  version: z.literal(INSTANT_EVAL_EVENT_VERSIONS.REQUESTED),
  data: instantEvalRequestedEventDataSchema,
});
export interface InstantEvalRequestedEventSchema extends Named<
  typeof instantEvalRequestedEventSchemaDefinition
> {}
export const instantEvalRequestedEventSchema: InstantEvalRequestedEventSchema =
  instantEvalRequestedEventSchemaDefinition;
export type InstantEvalRequestedEvent = z.infer<typeof instantEvalRequestedEventSchema>;

const instantEvalPlannedEventDataSchemaDefinition = z.object({
  runId: z.string().min(1),
  /** Rows the key pass found, already bounded by the run's own limit. */
  total: z.number().int().nonnegative(),
  /** Rows one page judges, chosen from how large the sampled texts are. */
  pageSize: z.number().int().positive(),
  /** Whether the statement matched more rows than the run may judge. */
  isCapped: z.boolean(),
  /**
   * The optional key columns the statement projects, in catalogue order, so a
   * page's key pass names only columns that exist: a statement grouped by
   * conversation has no `SpanId`, and naming one would refuse the page.
   */
  keyColumns: z.array(z.string()),
});
export interface InstantEvalPlannedEventDataSchema extends Named<
  typeof instantEvalPlannedEventDataSchemaDefinition
> {}
export const instantEvalPlannedEventDataSchema: InstantEvalPlannedEventDataSchema =
  instantEvalPlannedEventDataSchemaDefinition;
export type InstantEvalPlannedEventData = z.infer<typeof instantEvalPlannedEventDataSchema>;

const instantEvalPlannedEventSchemaDefinition = z.object({
  ...instantEvalEventSchema.shape,
  type: z.literal(INSTANT_EVAL_EVENT_TYPES.PLANNED),
  version: z.literal(INSTANT_EVAL_EVENT_VERSIONS.PLANNED),
  data: instantEvalPlannedEventDataSchema,
});
export interface InstantEvalPlannedEventSchema extends Named<
  typeof instantEvalPlannedEventSchemaDefinition
> {}
export const instantEvalPlannedEventSchema: InstantEvalPlannedEventSchema =
  instantEvalPlannedEventSchemaDefinition;
export type InstantEvalPlannedEvent = z.infer<typeof instantEvalPlannedEventSchema>;

const instantEvalPageJudgedEventDataSchemaDefinition = z.object({
  runId: z.string().min(1),
  page: z.number().int().positive(),
  /** Rows this page judged. */
  rows: z.number().int().nonnegative(),
  /** Boolean matches of this page, or null when the run asked no boolean question. */
  matched: z.number().int().nonnegative().nullable().default(null),
  matchedByQuestion: z.record(z.string(), z.number()),
  failed: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  requests: z.number().int().nonnegative(),
  /** What this page's routed calls cost us, summed; zero when the run is not routed. */
  costNanoUsd: z.number().int().nonnegative().default(0),
  /** The input tokens `costNanoUsd` covers; an event written before it reads as unrouted. */
  routedInputTokens: z.number().int().nonnegative().default(0),
  /** Output tokens this page's judgements reported, never priced; an older event reads none. */
  outputTokens: z.number().int().nonnegative().default(0),
  /**
   * What sends with no usage back may have cost us: never billed, but used up on a routed run's
   * ceiling. Left out when there is none.
   */
  unbilledNanoUsd: z.number().int().positive().optional(),
  /** The last trace id of this page, where the next one starts. Null ends the run. */
  cursor: z.string().nullable(),
  cursorSpanId: z.string().nullable().default(null),
  hasNextPage: z.boolean(),
});
export interface InstantEvalPageJudgedEventDataSchema extends Named<
  typeof instantEvalPageJudgedEventDataSchemaDefinition
> {}
export const instantEvalPageJudgedEventDataSchema: InstantEvalPageJudgedEventDataSchema =
  instantEvalPageJudgedEventDataSchemaDefinition;
export type InstantEvalPageJudgedEventData = z.infer<typeof instantEvalPageJudgedEventDataSchema>;

const instantEvalPageJudgedEventSchemaDefinition = z.object({
  ...instantEvalEventSchema.shape,
  type: z.literal(INSTANT_EVAL_EVENT_TYPES.PAGE_JUDGED),
  version: z.literal(INSTANT_EVAL_EVENT_VERSIONS.PAGE_JUDGED),
  data: instantEvalPageJudgedEventDataSchema,
});
export interface InstantEvalPageJudgedEventSchema extends Named<
  typeof instantEvalPageJudgedEventSchemaDefinition
> {}
export const instantEvalPageJudgedEventSchema: InstantEvalPageJudgedEventSchema =
  instantEvalPageJudgedEventSchemaDefinition;
export type InstantEvalPageJudgedEvent = z.infer<typeof instantEvalPageJudgedEventSchema>;

const instantEvalCancelRequestedEventDataSchemaDefinition = z.object({
  runId: z.string().min(1),
  /** Who asked, when a member did rather than the platform. */
  requestedByUserId: z.string().nullable(),
});
export interface InstantEvalCancelRequestedEventDataSchema extends Named<
  typeof instantEvalCancelRequestedEventDataSchemaDefinition
> {}
export const instantEvalCancelRequestedEventDataSchema: InstantEvalCancelRequestedEventDataSchema =
  instantEvalCancelRequestedEventDataSchemaDefinition;
export type InstantEvalCancelRequestedEventData = z.infer<
  typeof instantEvalCancelRequestedEventDataSchema
>;

const instantEvalCancelRequestedEventSchemaDefinition = z.object({
  ...instantEvalEventSchema.shape,
  type: z.literal(INSTANT_EVAL_EVENT_TYPES.CANCEL_REQUESTED),
  version: z.literal(INSTANT_EVAL_EVENT_VERSIONS.CANCEL_REQUESTED),
  data: instantEvalCancelRequestedEventDataSchema,
});
export interface InstantEvalCancelRequestedEventSchema extends Named<
  typeof instantEvalCancelRequestedEventSchemaDefinition
> {}
export const instantEvalCancelRequestedEventSchema: InstantEvalCancelRequestedEventSchema =
  instantEvalCancelRequestedEventSchemaDefinition;
export type InstantEvalCancelRequestedEvent = z.infer<typeof instantEvalCancelRequestedEventSchema>;

const instantEvalFinishedEventDataSchemaDefinition = z.object({
  runId: z.string().min(1),
  outcome: z.enum(INSTANT_EVAL_OUTCOMES),
  /** The code of the failure that ended it, when one did. Never prose. */
  errorCode: z.string().nullable(),
  /** What the run judged in total, summed from its pages. */
  inputTokens: z.number().int().nonnegative(),
  requests: z.number().int().nonnegative(),
  /** What the run's routed calls cost us, summed from its pages; zero when it was not routed. */
  costNanoUsd: z.number().int().nonnegative().default(0),
  /** What the judge charged us, and what the customer is charged. */
  costUsd: z.number().nonnegative(),
  priceUsd: z.number().nonnegative(),
});
export interface InstantEvalFinishedEventDataSchema extends Named<
  typeof instantEvalFinishedEventDataSchemaDefinition
> {}
export const instantEvalFinishedEventDataSchema: InstantEvalFinishedEventDataSchema =
  instantEvalFinishedEventDataSchemaDefinition;
export type InstantEvalFinishedEventData = z.infer<typeof instantEvalFinishedEventDataSchema>;

const instantEvalFinishedEventSchemaDefinition = z.object({
  ...instantEvalEventSchema.shape,
  type: z.literal(INSTANT_EVAL_EVENT_TYPES.FINISHED),
  version: z.literal(INSTANT_EVAL_EVENT_VERSIONS.FINISHED),
  data: instantEvalFinishedEventDataSchema,
});
export interface InstantEvalFinishedEventSchema extends Named<
  typeof instantEvalFinishedEventSchemaDefinition
> {}
export const instantEvalFinishedEventSchema: InstantEvalFinishedEventSchema =
  instantEvalFinishedEventSchemaDefinition;
export type InstantEvalFinishedEvent = z.infer<typeof instantEvalFinishedEventSchema>;

/**
 * A routed page that reported after its run finished: the finish did not count it, so it is
 * billed on its own spend row, and its cost and price are added to the finished run's row.
 */
const instantEvalLatePageBilledEventDataSchemaDefinition = z.object({
  runId: z.string().min(1),
  page: z.number().int().positive(),
  inputTokens: z.number().int().nonnegative(),
  requests: z.number().int().nonnegative(),
  costNanoUsd: z.number().int().nonnegative(),
  routedInputTokens: z.number().int().nonnegative(),
  /** What this page cost us and what the customer is charged for it, as its spend row bills. */
  costUsd: z.number().nonnegative(),
  priceUsd: z.number().nonnegative(),
});
export interface InstantEvalLatePageBilledEventDataSchema extends Named<
  typeof instantEvalLatePageBilledEventDataSchemaDefinition
> {}
export const instantEvalLatePageBilledEventDataSchema: InstantEvalLatePageBilledEventDataSchema =
  instantEvalLatePageBilledEventDataSchemaDefinition;
export type InstantEvalLatePageBilledEventData = z.infer<
  typeof instantEvalLatePageBilledEventDataSchema
>;

const instantEvalLatePageBilledEventSchemaDefinition = z.object({
  ...instantEvalEventSchema.shape,
  type: z.literal(INSTANT_EVAL_EVENT_TYPES.LATE_PAGE_BILLED),
  version: z.literal(INSTANT_EVAL_EVENT_VERSIONS.LATE_PAGE_BILLED),
  data: instantEvalLatePageBilledEventDataSchema,
});
export interface InstantEvalLatePageBilledEventSchema extends Named<
  typeof instantEvalLatePageBilledEventSchemaDefinition
> {}
export const instantEvalLatePageBilledEventSchema: InstantEvalLatePageBilledEventSchema =
  instantEvalLatePageBilledEventSchemaDefinition;
export type InstantEvalLatePageBilledEvent = z.infer<typeof instantEvalLatePageBilledEventSchema>;

/**
 * Spend billed beside a run, which its finish never counts: a page attempt that was judged and then
 * failed, or a send given up on whose tokens came later. Added to the run's row, before or after
 * its finish, so the row's price is everything the run was charged.
 */
const instantEvalSpendBesideBilledEventDataSchemaDefinition = z.object({
  runId: z.string().min(1),
  /** The id its spend row carries, so a repeated command adds it once. */
  besideId: z.string().min(1),
  /** What it cost us and what the customer is charged for it, as its spend row bills. */
  costUsd: z.number().nonnegative(),
  priceUsd: z.number().nonnegative(),
});
export interface InstantEvalSpendBesideBilledEventDataSchema extends Named<
  typeof instantEvalSpendBesideBilledEventDataSchemaDefinition
> {}
export const instantEvalSpendBesideBilledEventDataSchema: InstantEvalSpendBesideBilledEventDataSchema =
  instantEvalSpendBesideBilledEventDataSchemaDefinition;
export type InstantEvalSpendBesideBilledEventData = z.infer<
  typeof instantEvalSpendBesideBilledEventDataSchema
>;

const instantEvalSpendBesideBilledEventSchemaDefinition = z.object({
  ...instantEvalEventSchema.shape,
  type: z.literal(INSTANT_EVAL_EVENT_TYPES.SPEND_BESIDE_BILLED),
  version: z.literal(INSTANT_EVAL_EVENT_VERSIONS.SPEND_BESIDE_BILLED),
  data: instantEvalSpendBesideBilledEventDataSchema,
});
export interface InstantEvalSpendBesideBilledEventSchema extends Named<
  typeof instantEvalSpendBesideBilledEventSchemaDefinition
> {}
export const instantEvalSpendBesideBilledEventSchema: InstantEvalSpendBesideBilledEventSchema =
  instantEvalSpendBesideBilledEventSchemaDefinition;
export type InstantEvalSpendBesideBilledEvent = z.infer<
  typeof instantEvalSpendBesideBilledEventSchema
>;

/**
 * A page that failed on its last attempt, or with an error the outbox will not retry. It names
 * only the page and the code: the run's process finishes it as failed with what its judged pages
 * summed, so the finish bills them (ADR-174 decision 24).
 */
const instantEvalPageFailedEventDataSchemaDefinition = z.object({
  runId: z.string().min(1),
  page: z.number().int().positive(),
  /** The failure's code, never prose. */
  errorCode: z.string().min(1),
});
export interface InstantEvalPageFailedEventDataSchema extends Named<
  typeof instantEvalPageFailedEventDataSchemaDefinition
> {}
export const instantEvalPageFailedEventDataSchema: InstantEvalPageFailedEventDataSchema =
  instantEvalPageFailedEventDataSchemaDefinition;
export type InstantEvalPageFailedEventData = z.infer<typeof instantEvalPageFailedEventDataSchema>;

const instantEvalPageFailedEventSchemaDefinition = z.object({
  ...instantEvalEventSchema.shape,
  type: z.literal(INSTANT_EVAL_EVENT_TYPES.PAGE_FAILED),
  version: z.literal(INSTANT_EVAL_EVENT_VERSIONS.PAGE_FAILED),
  data: instantEvalPageFailedEventDataSchema,
});
export interface InstantEvalPageFailedEventSchema extends Named<
  typeof instantEvalPageFailedEventSchemaDefinition
> {}
export const instantEvalPageFailedEventSchema: InstantEvalPageFailedEventSchema =
  instantEvalPageFailedEventSchemaDefinition;
export type InstantEvalPageFailedEvent = z.infer<typeof instantEvalPageFailedEventSchema>;

/** Every event one run's pipeline folds. */
export type InstantEvalProcessingEvent =
  | InstantEvalRequestedEvent
  | InstantEvalPlannedEvent
  | InstantEvalPageJudgedEvent
  | InstantEvalCancelRequestedEvent
  | InstantEvalFinishedEvent
  | InstantEvalLatePageBilledEvent
  | InstantEvalSpendBesideBilledEvent
  | InstantEvalPageFailedEvent;
