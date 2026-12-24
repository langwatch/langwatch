/**
 * The daily insights run: Langy reads one board for one person and hands back findings, which
 * the insight module checks and files. Langy only reads; filing is the module's own write.
 * @see modules/insight/specs/insight-daily-run.feature
 * @see modules/insight/adrs/004-daily-run.md
 */

import type { Named } from "@langwatch/module";
import { z } from "zod";

import {
  DEFAULT_INSIGHT_VALID_DAYS,
  insightBodySchema,
  insightProjectScopeSchema,
  insightTitleSchema,
  insightToneSchema,
  insightTopicSchema,
  insightValidDaysSchema,
  stripToText,
} from "./insight.ts";

const boardPointerShape = {
  id: z.string().min(1).max(200),
  /** The name as it was when the pointer was written; a run reads the live name itself. */
  name: z.string().trim().min(1).max(200),
};

/**
 * The board a run reads. Only a pointer: a stored board by its dashboard id, or a From
 * LangWatch board by its template id. A run checks that it exists, and as whom, when it runs.
 */
const insightRunBoardSchemaDefinition = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("dashboard"), ...boardPointerShape }).strict(),
  z.object({ kind: z.literal("template"), ...boardPointerShape }).strict(),
]);
export interface InsightRunBoardSchema extends Named<typeof insightRunBoardSchemaDefinition> {}
export const insightRunBoardSchema: InsightRunBoardSchema = insightRunBoardSchemaDefinition;
export type InsightRunBoard = z.infer<typeof insightRunBoardSchema>;

/** How many findings one run may file; whatever Langy returns is cut to it. */
export const INSIGHT_RUN_MAX_INSIGHTS_CHOICES = [1, 3, 5, 10] as const;
export const DEFAULT_INSIGHT_RUN_MAX_INSIGHTS = 3;
export const insightRunMaxInsightsSchema = z.literal(INSIGHT_RUN_MAX_INSIGHTS_CHOICES);
export type InsightRunMaxInsights = z.infer<typeof insightRunMaxInsightsSchema>;

/**
 * `skipped` is a run its person could not have; `nothing` is one that found no news: Langy
 * read the board and reported none, or the project took no trace and Langy was not asked.
 */
export const INSIGHT_RUN_OUTCOMES = ["filed", "nothing", "failed", "skipped"] as const;
export const insightRunOutcomeSchema = z.enum(INSIGHT_RUN_OUTCOMES);
export type InsightRunOutcome = z.infer<typeof insightRunOutcomeSchema>;

/**
 * Why a run never reached Langy. `board_unreadable`: dashboards or custom charts are off, or
 * the catalogue no longer offers the From LangWatch board. `organization_unconfirmed`: nobody in
 * the organisation has confirmed an address (ADR-220).
 */
export const INSIGHT_RUN_SKIP_REASONS = [
  "flag_off",
  "project_unavailable",
  "user_missing",
  "no_access",
  "langy_off",
  "organization_unconfirmed",
  "board_deleted",
  "board_unreadable",
  "board_empty",
] as const;
export type InsightRunSkipReason = (typeof INSIGHT_RUN_SKIP_REASONS)[number];

/**
 * Why a run failed; it may have filed some before it did. `finding_has_url`: a finding held a
 * web address, which a run never files.
 */
export const INSIGHT_RUN_FAILURE_REASONS = [
  "turn_failed",
  "turn_stopped",
  "needs_input",
  "timeout",
  "bad_output",
  "finding_has_url",
  "brief_changed",
  "rate_limited",
  "error",
] as const;
export type InsightRunFailureReason = (typeof INSIGHT_RUN_FAILURE_REASONS)[number];

/**
 * Why a run that could start found nothing without asking Langy. `no_new_traces`: the project
 * took no trace since the run's window began, so no widget had anything new to show.
 */
export const INSIGHT_RUN_QUIET_REASONS = ["no_new_traces"] as const;
export type InsightRunQuietReason = (typeof INSIGHT_RUN_QUIET_REASONS)[number];

/** Reasons no run records any more, still read from runs recorded before they retired. */
export const INSIGHT_RUN_RETIRED_REASONS = ["template_board"] as const;
export type InsightRunRetiredReason = (typeof INSIGHT_RUN_RETIRED_REASONS)[number];

/** Every reason a recorded `skipped` run can carry: the live ones and the retired. */
export const INSIGHT_RUN_RECORDED_SKIP_REASONS = [
  ...INSIGHT_RUN_SKIP_REASONS,
  ...INSIGHT_RUN_RETIRED_REASONS,
] as const;

export const insightRunReasonSchema = z.enum([
  ...INSIGHT_RUN_RECORDED_SKIP_REASONS,
  ...INSIGHT_RUN_FAILURE_REASONS,
  ...INSIGHT_RUN_QUIET_REASONS,
]);
export type InsightRunReason = z.infer<typeof insightRunReasonSchema>;

/**
 * The queries a run tried, by how each ended: `failed` and `unconfirmed` are kept apart, and
 * neither is counted in the other. The rest of `tried` are known to have worked. When a loop ran
 * its queries an unknown number of times, `isTriedUnknown` is true and `tried` is a lower bound.
 */
const insightRunQueryCountsSchemaDefinition = z.object({
  tried: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  unconfirmed: z.number().int().nonnegative(),
  isTriedUnknown: z.boolean().optional(),
});
export interface InsightRunQueryCountsSchema extends Named<
  typeof insightRunQueryCountsSchemaDefinition
> {}
export const insightRunQueryCountsSchema: InsightRunQueryCountsSchema =
  insightRunQueryCountsSchemaDefinition;
export type InsightRunQueryCounts = z.infer<typeof insightRunQueryCountsSchema>;

/** A schedule whose runs ended `skipped` on this many scheduled days in a row turns itself off. */
export const INSIGHT_SCHEDULE_SKIPPED_DAYS_BEFORE_OFF = 7;

/**
 * Four tries: the held session key spans them, and an unlanded grant fails with `retryAfterMs`,
 * which the outbox honours. Folds have no fixed lag; three 40 s waits give at least 120 s, which
 * covered a proof run's 114 s (langwatch/langwatch#9506). A model call failing for good: no fifth.
 */
export const INSIGHT_DAILY_RUN_MAX_ATTEMPTS = 4;

/** How long a run waits for Langy's turn unless `INSIGHT_DAILY_RUN_TURN_TIMEOUT_MS` says else. */
export const INSIGHT_DAILY_RUN_TURN_WAIT_MS = 25 * 60_000;

/** Longer than a run may wait for Langy, so a slow run is never handed to a second pod. */
export const INSIGHT_DAILY_RUN_LEASE_MS = 35 * 60_000;

/** The longest wait an override may set: five minutes inside the lease, for the run to settle. */
export const INSIGHT_DAILY_RUN_TURN_WAIT_MAX_MS = INSIGHT_DAILY_RUN_LEASE_MS - 5 * 60_000;

/** A run's held Langy key must outlive the run's lease, with five minutes to settle. */
export const INSIGHT_DAILY_RUN_HELD_KEY_MIN_REMAINING_MS = INSIGHT_DAILY_RUN_LEASE_MS + 5 * 60_000;

/**
 * A run with no outcome this long after it started is lost, and blocks no more: room for two
 * full turns and the retries' waits. A later attempt of a lost run finds itself handed on.
 */
export const INSIGHT_DAILY_RUN_EXPIRY_MS = 80 * 60_000;

/**
 * Why the system turned a schedule off. `board_deleted`: a run found its board gone.
 * `skipped_days`: its runs were skipped too many days in a row. `member_removed` and
 * `project_archived`: the person left the organisation, or the project was archived.
 */
export const INSIGHT_SCHEDULE_OFF_REASONS = [
  "board_deleted",
  "skipped_days",
  "member_removed",
  "project_archived",
] as const;
export const insightScheduleOffReasonSchema = z.enum(INSIGHT_SCHEDULE_OFF_REASONS);
export type InsightScheduleOffReason = z.infer<typeof insightScheduleOffReasonSchema>;

/** How a run ended, as its person reads it. */
const insightLastRunSchema = z.object({
  /** Epoch milliseconds. */
  at: z.number(),
  outcome: insightRunOutcomeSchema,
  reason: insightRunReasonSchema.nullable(),
  /** Null when the run could not read what it filed: then nothing is claimed of it. */
  filedCount: z.number().int().nonnegative().nullable(),
  /** How many insights the run found still true and renewed; they are not new. */
  renewedCount: z.number().int().nonnegative(),
  /** How the run's queries ended; absent when the run did not count them. */
  queries: insightRunQueryCountsSchema.optional(),
  conversationId: z.string().nullable(),
});

/**
 * The last run as its own person reads it, by id: Run now waits for the run its request named.
 * `startedAt` (epoch milliseconds) is when Langy took its turn; absent for a run that never
 * reached Langy and for one settled before the row kept its start.
 */
const insightOwnLastRunSchema = z.object({
  ...insightLastRunSchema.shape,
  runId: z.string(),
  startedAt: z.number().optional(),
});

/** One person's run on one board, as they read it: the board and how the last run ended. */
const insightDailyRunSchemaDefinition = z.object({
  id: z.string(),
  board: insightRunBoardSchema,
  /** Null until a run settled. */
  lastRun: insightLastRunSchema.nullable(),
});
export interface InsightDailyRunSchema extends Named<typeof insightDailyRunSchemaDefinition> {}
export const insightDailyRunSchema: InsightDailyRunSchema = insightDailyRunSchemaDefinition;
export type InsightDailyRun = z.infer<typeof insightDailyRunSchema>;

/** The hour of the day a schedule runs at, read in its own time zone. */
export const insightRunHourSchema = z.number().int().min(0).max(23);

/** Whether the runtime knows the zone by name. An offset such as `+02:00` is not a zone. */
function isKnownTimezone(timezone: string): boolean {
  if (!/^[A-Za-z]/.test(timezone)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/** An IANA zone name, such as `Europe/Amsterdam` or `UTC`. */
const insightRunTimezoneSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(isKnownTimezone, { message: "The time zone must be an IANA zone name." });

/** The most a person's writing notes for their daily run may hold. */
export const INSIGHT_RUN_INSTRUCTIONS_MAX = 500;

/**
 * A person's writing notes for their daily run: plain text, trimmed, at most 500 characters,
 * refused with `too_big` past that. Blank reads as none. They steer wording, length and tone
 * only: the brief frames them so, apart from its data. Absent means none, as before notes.
 */
export const insightRunInstructionsSchema = z
  .string()
  .overwrite(stripToText)
  .trim()
  .max(INSIGHT_RUN_INSTRUCTIONS_MAX)
  .transform((notes) => notes || null)
  .nullish();

/**
 * What a person chose for a board's daily run: when it runs, how much it may file and how it
 * writes.
 */
const insightRunSettingsSchemaDefinition = z.object({
  hour: insightRunHourSchema,
  timezone: insightRunTimezoneSchema,
  maxInsights: insightRunMaxInsightsSchema,
  instructions: insightRunInstructionsSchema,
});
export interface InsightRunSettingsSchema extends Named<
  typeof insightRunSettingsSchemaDefinition
> {}
export const insightRunSettingsSchema: InsightRunSettingsSchema =
  insightRunSettingsSchemaDefinition;
export type InsightRunSettings = z.infer<typeof insightRunSettingsSchema>;

/** `undecided`: the person has not turned the run on or off yet. */
export const INSIGHT_SCHEDULE_STATES = ["undecided", "off", "on"] as const;
export const insightScheduleStateSchema = z.enum(INSIGHT_SCHEDULE_STATES);
export type InsightScheduleState = z.infer<typeof insightScheduleStateSchema>;

/**
 * One person's daily run setting on one board, as they alone read it. `settings` is what they
 * last chose, kept while the run is off, and null until they turned it on once.
 */
const insightDailyRunSettingSchemaDefinition = z.object({
  state: insightScheduleStateSchema,
  settings: insightRunSettingsSchema.nullable(),
  /** Null until a run settled. */
  lastRun: insightOwnLastRunSchema.nullable(),
  /** Why the system turned it off; null while it is on, and when the person turned it off. */
  offReason: insightScheduleOffReasonSchema.nullable(),
  /**
   * The run that started and has not settled, by id and Langy conversation. Null when none has,
   * or it started longer ago than a run may take. `startedAt` is epoch milliseconds.
   */
  runInFlight: z
    .object({ runId: z.string(), conversationId: z.string(), startedAt: z.number() })
    .nullable(),
  /**
   * The run that started longer ago than a run may take and recorded no outcome: it never
   * finished, and the next run records it. Absent or null when there is none.
   */
  lostRun: z.object({ runId: z.string(), startedAt: z.number() }).nullish(),
});
export interface InsightDailyRunSettingSchema extends Named<
  typeof insightDailyRunSettingSchemaDefinition
> {}
export const insightDailyRunSettingSchema: InsightDailyRunSettingSchema =
  insightDailyRunSettingSchemaDefinition;
export type InsightDailyRunSetting = z.infer<typeof insightDailyRunSettingSchema>;

/** One board's daily run as its person reads it in their inbox: the board beside its setting. */
const insightBoardDailyRunSchemaDefinition = z.object({
  board: insightRunBoardSchema,
  setting: insightDailyRunSettingSchema,
});
export interface InsightBoardDailyRunSchema extends Named<
  typeof insightBoardDailyRunSchemaDefinition
> {}
export const insightBoardDailyRunSchema: InsightBoardDailyRunSchema =
  insightBoardDailyRunSchemaDefinition;
export type InsightBoardDailyRun = z.infer<typeof insightBoardDailyRunSchema>;

/**
 * One schedule as an operator lists it, across projects: whose it is, which board, whether it
 * is on and why not, when it next runs and how its last run ended. Instants are epoch
 * milliseconds.
 */
const insightOperatorDailyScheduleSchemaDefinition = z.object({
  scheduleId: z.string(),
  projectId: z.string(),
  userId: z.string(),
  board: insightRunBoardSchema,
  state: z.enum(["on", "off"]),
  offReason: insightScheduleOffReasonSchema.nullable(),
  settings: insightRunSettingsSchema.nullable(),
  /** The wake the schedule's process has armed; null when it is off or lost its wake. */
  nextRunAt: z.number().nullable(),
  lastRun: insightLastRunSchema.nullable(),
  /** The scheduled days in a row whose run ended `skipped`. */
  consecutiveSkips: z.number().int().nonnegative(),
});
export interface InsightOperatorDailyScheduleSchema extends Named<
  typeof insightOperatorDailyScheduleSchemaDefinition
> {}
export const insightOperatorDailyScheduleSchema: InsightOperatorDailyScheduleSchema =
  insightOperatorDailyScheduleSchemaDefinition;
export type InsightOperatorDailySchedule = z.infer<typeof insightOperatorDailyScheduleSchema>;

/** Which board's daily run a person reads: the pointer's kind and id, no name. */
const insightBoardDailyRunScopeSchemaDefinition = z.object({
  ...insightProjectScopeSchema.shape,
  board: z.object({ kind: z.enum(["dashboard", "template"]), id: boardPointerShape.id }).strict(),
});
export interface InsightBoardDailyRunScopeSchema extends Named<
  typeof insightBoardDailyRunScopeSchemaDefinition
> {}
export const insightBoardDailyRunScopeSchema: InsightBoardDailyRunScopeSchema =
  insightBoardDailyRunScopeSchemaDefinition;
export type InsightBoardDailyRunScope = z.infer<typeof insightBoardDailyRunScopeSchema>;

/** Turns a board's daily run on, or changes when it runs, how much it files and how it writes. */
const configureInsightDailyRunInputSchemaDefinition = z.object({
  ...insightProjectScopeSchema.shape,
  board: insightRunBoardSchema,
  ...insightRunSettingsSchema.shape,
});
export interface ConfigureInsightDailyRunInputSchema extends Named<
  typeof configureInsightDailyRunInputSchemaDefinition
> {}
export const configureInsightDailyRunInputSchema: ConfigureInsightDailyRunInputSchema =
  configureInsightDailyRunInputSchemaDefinition;
export type ConfigureInsightDailyRunInput = z.infer<typeof configureInsightDailyRunInputSchema>;

/** Turns a board's daily run off. */
const turnOffInsightDailyRunInputSchemaDefinition = z.object({
  ...insightProjectScopeSchema.shape,
  board: insightRunBoardSchema,
});
export interface TurnOffInsightDailyRunInputSchema extends Named<
  typeof turnOffInsightDailyRunInputSchemaDefinition
> {}
export const turnOffInsightDailyRunInputSchema: TurnOffInsightDailyRunInputSchema =
  turnOffInsightDailyRunInputSchemaDefinition;
export type TurnOffInsightDailyRunInput = z.infer<typeof turnOffInsightDailyRunInputSchema>;

const requestInsightDailyRunInputSchemaDefinition = z.object({
  ...insightProjectScopeSchema.shape,
  userId: z.string().min(1),
  board: insightRunBoardSchema,
  maxInsights: insightRunMaxInsightsSchema.default(DEFAULT_INSIGHT_RUN_MAX_INSIGHTS),
});
export interface RequestInsightDailyRunInputSchema extends Named<
  typeof requestInsightDailyRunInputSchemaDefinition
> {}
export const requestInsightDailyRunInputSchema: RequestInsightDailyRunInputSchema =
  requestInsightDailyRunInputSchemaDefinition;
export type RequestInsightDailyRunInput = z.input<typeof requestInsightDailyRunInputSchema>;

/** Run now: the caller asks for one run of their own on a board, the run a schedule asks for. */
const runInsightDailyRunNowInputSchemaDefinition = requestInsightDailyRunInputSchemaDefinition.omit(
  { userId: true },
);
export interface RunInsightDailyRunNowInputSchema extends Named<
  typeof runInsightDailyRunNowInputSchemaDefinition
> {}
export const runInsightDailyRunNowInputSchema: RunInsightDailyRunNowInputSchema =
  runInsightDailyRunNowInputSchemaDefinition;

/**
 * The id of the run to follow: the request's, which the run it starts carries as its `runId`,
 * or the run already in flight on the board, when Run now requested nothing. `requestedAt` is
 * epoch milliseconds on the clock that stamps a run's start, to follow a run that held it.
 */
const insightDailyRunRequestedSchemaDefinition = z.object({
  requestId: z.string(),
  requestedAt: z.number(),
});
export interface InsightDailyRunRequestedSchema extends Named<
  typeof insightDailyRunRequestedSchemaDefinition
> {}
export const insightDailyRunRequestedSchema: InsightDailyRunRequestedSchema =
  insightDailyRunRequestedSchemaDefinition;
export type InsightDailyRunRequested = z.infer<typeof insightDailyRunRequestedSchema>;

/** The fence tag of the block an answer ended with before the card; read for one release. */
export const INSIGHT_RUN_FINDINGS_FENCE_TAG = "langwatch-insights";

/** A run's answer may name more than it may file, never an unbounded list. */
export const INSIGHT_RUN_MAX_FINDINGS_IN_ANSWER = 50;

/** A run's finding is a headline and a few paragraphs; shorter than what a person may save. */
export const INSIGHT_RUN_FINDING_TITLE_MAX = 120;
export const INSIGHT_RUN_FINDING_BODY_MAX = 4_000;
/** A finding's key is a few words joined by hyphens, never a sentence. */
export const INSIGHT_RUN_FINDING_KEY_MAX = 80;
/** A finding may name more actions than an insight keeps; past this many the rest go unread. */
export const INSIGHT_RUN_FINDING_ACTIONS_MAX_IN_ANSWER = 20;

/** A list of actions cut to its first ones: a long list drops actions, never the finding. */
function firstActionsOf(actions: unknown): unknown {
  return Array.isArray(actions)
    ? actions.slice(0, INSIGHT_RUN_FINDING_ACTIONS_MAX_IN_ANSWER)
    : actions;
}

/**
 * One finding as a run takes it from Langy's insights card. Strict: a key that is not listed
 * here refuses the whole answer, so an answer cannot name an owner, a project or a board.
 */
const insightRunFindingSchemaDefinition = z
  .object({
    title: insightTitleSchema.max(INSIGHT_RUN_FINDING_TITLE_MAX),
    body: insightBodySchema.max(INSIGHT_RUN_FINDING_BODY_MAX),
    tone: insightToneSchema,
    topic: insightTopicSchema.optional(),
    validDays: insightValidDaysSchema.default(DEFAULT_INSIGHT_VALID_DAYS),
    /** A widget of the board; one that is not on it is dropped, never trusted. */
    widgetId: z.string().min(1).max(200).optional(),
    lwql: z.string().trim().min(1).max(20_000).optional(),
    /** The chart's axis titles, loose like the actions: a bad one is dropped alone. */
    yLabel: z.unknown().optional(),
    xLabel: z.unknown().optional(),
    /** A name for what was found that stays the same when a later run finds it again. */
    key: z.string().trim().min(1).max(INSIGHT_RUN_FINDING_KEY_MAX).optional(),
    /** The open insight this finding repeats; one that is not the person's is ignored. */
    renews: z.string().min(1).max(200).optional(),
    /**
     * Loose on purpose: the module checks each action and the draft alone and drops a bad one,
     * so one over-long label, or one action too many, never refuses the whole answer.
     */
    actions: z.preprocess(firstActionsOf, z.array(z.unknown())).optional(),
    draft: z.unknown().optional(),
    draftHeader: z.unknown().optional(),
  })
  .strict();
export interface InsightRunFindingSchema extends Named<typeof insightRunFindingSchemaDefinition> {}
export const insightRunFindingSchema: InsightRunFindingSchema = insightRunFindingSchemaDefinition;
export type InsightRunFinding = z.infer<typeof insightRunFindingSchema>;

const insightRunFindingsSchemaDefinition = z
  .object({
    findings: z.array(insightRunFindingSchema).max(INSIGHT_RUN_MAX_FINDINGS_IN_ANSWER),
  })
  .strict();
export interface InsightRunFindingsSchema extends Named<
  typeof insightRunFindingsSchemaDefinition
> {}
export const insightRunFindingsSchema: InsightRunFindingsSchema =
  insightRunFindingsSchemaDefinition;
