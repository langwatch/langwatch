/**
 * Event DATA schemas of the daily run pipeline: one aggregate per person and board. Every
 * event names the person and the board, so each can be read, and folded, on its own.
 */

import { KSUID_LAYOUTS } from "@langwatch/ksuid";
import type { Named } from "@langwatch/module";
import { z } from "zod";

import {
  INSIGHT_RUN_INSTRUCTIONS_MAX,
  insightRunBoardSchema,
  insightRunHourSchema,
  insightRunMaxInsightsSchema,
  insightRunOutcomeSchema,
  insightRunQueryCountsSchema,
  insightRunReasonSchema,
  insightScheduleOffReasonSchema,
} from "./insight-daily-run.ts";

const scheduleRefShape = {
  scheduleId: z.string().min(1),
  userId: z.string().min(1),
  board: insightRunBoardSchema,
};

/**
 * The person's writing notes, checked at the door. Absent on an event stored before notes, and
 * on one whose person wrote none: both read as no notes, with no upcast.
 */
const instructionsShape = {
  instructions: z.string().max(INSIGHT_RUN_INSTRUCTIONS_MAX).nullish(),
};

/**
 * A person or an operator asked for one run now. The run takes its notes from here, never
 * from the row, so every attempt of it writes the same brief.
 */
const insightRunRequestedEventDataSchemaDefinition = z.object({
  ...scheduleRefShape,
  requestId: z.string().min(1),
  maxInsights: insightRunMaxInsightsSchema,
  ...instructionsShape,
});
export interface InsightRunRequestedEventDataSchema extends Named<
  typeof insightRunRequestedEventDataSchemaDefinition
> {}
export const insightRunRequestedEventDataSchema: InsightRunRequestedEventDataSchema =
  insightRunRequestedEventDataSchemaDefinition;
export type InsightRunRequestedEventData = z.infer<typeof insightRunRequestedEventDataSchema>;

/**
 * When the schedule's process started the run, epoch milliseconds: the order of its runs
 * (ADR-004). Optional wherever it rides: a run an older worker carried has none, and is
 * ordered by its slot, which is never after its start.
 */
export const insightRunSinceSchema = z.number().nonnegative();

/** The run passed its gate and Langy took the turn. `slot` is the instant the run is for. */
const insightRunStartedEventDataSchemaDefinition = z.object({
  ...scheduleRefShape,
  runId: z.string().min(1),
  slot: z.number().int().nonnegative(),
  since: insightRunSinceSchema.optional(),
  conversationId: z.string().min(1),
  turnId: z.string().min(1),
});
export interface InsightRunStartedEventDataSchema extends Named<
  typeof insightRunStartedEventDataSchemaDefinition
> {}
export const insightRunStartedEventDataSchema: InsightRunStartedEventDataSchema =
  insightRunStartedEventDataSchemaDefinition;
export type InsightRunStartedEventData = z.infer<typeof insightRunStartedEventDataSchema>;

/**
 * How the run ended. A run skipped before Langy took the turn names no conversation.
 * `renewedCount` came with renewal: an event stored before it reads as none renewed.
 */
const insightRunSettledEventDataSchemaDefinition = z.object({
  ...scheduleRefShape,
  runId: z.string().min(1),
  slot: z.number().int().nonnegative(),
  since: insightRunSinceSchema.optional(),
  outcome: insightRunOutcomeSchema,
  reason: insightRunReasonSchema.nullable(),
  filedCount: z.number().int().nonnegative(),
  /**
   * True when what the run filed could not be read: `filedCount` is then only what is sure. Absent
   * on an event stored before it, and on every run whose count is known.
   */
  isFiledCountUnknown: z.boolean().optional(),
  renewedCount: z.number().int().nonnegative().default(0),
  /**
   * How the run's queries ended. Absent on an event stored before it, and on a run that checked
   * no answer.
   */
  queries: insightRunQueryCountsSchema.optional(),
  conversationId: z.string().min(1).nullable(),
  /**
   * The run's audit key layout. An event stored before it, or by an older release, has none and
   * reads as v1-legacy, so its key never changes (#9575).
   */
  idLayout: z.enum(KSUID_LAYOUTS).nullish(),
});
export interface InsightRunSettledEventDataSchema extends Named<
  typeof insightRunSettledEventDataSchemaDefinition
> {}
export const insightRunSettledEventDataSchema: InsightRunSettledEventDataSchema =
  insightRunSettledEventDataSchemaDefinition;
export type InsightRunSettledEventData = z.infer<typeof insightRunSettledEventDataSchema>;

/**
 * What the schedule runs with: the person turned it on or changed it, or a reconcile pass
 * hands its process the row's settings again. The zone was checked at the door, so a stored
 * event parses whatever zones a later runtime knows.
 */
const insightScheduleConfiguredEventDataSchemaDefinition = z.object({
  ...scheduleRefShape,
  hour: insightRunHourSchema,
  timezone: z.string().min(1).max(64),
  maxInsights: insightRunMaxInsightsSchema,
  ...instructionsShape,
});
export interface InsightScheduleConfiguredEventDataSchema extends Named<
  typeof insightScheduleConfiguredEventDataSchemaDefinition
> {}
export const insightScheduleConfiguredEventDataSchema: InsightScheduleConfiguredEventDataSchema =
  insightScheduleConfiguredEventDataSchemaDefinition;
export type InsightScheduleConfiguredEventData = z.infer<
  typeof insightScheduleConfiguredEventDataSchema
>;

/**
 * The daily run is off. `person`: they turned it off, and `reason` is null. `system`: a run or
 * a clean-up did, and `reason` says why. Before the other reasons it held `board_deleted` alone.
 */
const insightScheduleTurnedOffEventDataSchemaDefinition = z.object({
  ...scheduleRefShape,
  by: z.enum(["person", "system"]),
  reason: insightScheduleOffReasonSchema.nullable(),
});
export interface InsightScheduleTurnedOffEventDataSchema extends Named<
  typeof insightScheduleTurnedOffEventDataSchemaDefinition
> {}
export const insightScheduleTurnedOffEventDataSchema: InsightScheduleTurnedOffEventDataSchema =
  insightScheduleTurnedOffEventDataSchemaDefinition;
export type InsightScheduleTurnedOffEventData = z.infer<
  typeof insightScheduleTurnedOffEventDataSchema
>;
