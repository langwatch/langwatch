/**
 * The insight pipeline's names. One aggregate per insight, the project is the tenant, and
 * its owner's seen, done and kept state rides on the same stream.
 * @see modules/insight/adrs/001-insight-aggregate.md
 */

export const INSIGHT_EVENT_TYPES = {
  FILED: "lw.insight.filed",
  RENEWED: "lw.insight.renewed",
  SEEN: "lw.insight.seen",
  ARCHIVED: "lw.insight.archived",
  KEPT: "lw.insight.kept",
  POSTPONED: "lw.insight.postponed",
  ACTED: "lw.insight.acted",
} as const;

/** Every event the pipeline carries; a read naming these is refetched when one commits. */
export const INSIGHT_PROCESSING_EVENT_TYPES = [
  INSIGHT_EVENT_TYPES.FILED,
  INSIGHT_EVENT_TYPES.RENEWED,
  INSIGHT_EVENT_TYPES.SEEN,
  INSIGHT_EVENT_TYPES.ARCHIVED,
  INSIGHT_EVENT_TYPES.KEPT,
  INSIGHT_EVENT_TYPES.POSTPONED,
  INSIGHT_EVENT_TYPES.ACTED,
] as const;

/** The events the reader projection folds: the owner's own acts. */
export const INSIGHT_READER_EVENT_TYPES = [
  INSIGHT_EVENT_TYPES.SEEN,
  INSIGHT_EVENT_TYPES.ARCHIVED,
  INSIGHT_EVENT_TYPES.KEPT,
  INSIGHT_EVENT_TYPES.POSTPONED,
] as const;

/** What changes a team's reactions read: a new team insight, a member's own act, or a press. */
export const INSIGHT_REACTION_EVENT_TYPES = [
  INSIGHT_EVENT_TYPES.FILED,
  ...INSIGHT_READER_EVENT_TYPES,
  INSIGHT_EVENT_TYPES.ACTED,
] as const;

export const INSIGHT_COMMAND_TYPES = {
  FILE: "lw.insight.file",
  RENEW: "lw.insight.renew",
  MARK_SEEN: "lw.insight.mark_seen",
  ARCHIVE: "lw.insight.archive",
  KEEP: "lw.insight.keep",
  POSTPONE: "lw.insight.postpone",
  ACT: "lw.insight.act",
} as const;

/** Event schema versions, calendar versioned. */
export const INSIGHT_EVENT_VERSIONS = {
  FILED: "2026-10-09",
  RENEWED: "2026-10-11",
  SEEN: "2026-10-09",
  ARCHIVED: "2026-10-09",
  KEPT: "2026-10-09",
  POSTPONED: "2026-12-18",
  ACTED: "2026-12-19",
} as const;

/** Projection schema versions, calendar versioned. */
export const INSIGHT_PROJECTION_VERSIONS = {
  INSIGHT: "2026-12-18",
  READER: "2026-12-18",
} as const;

export const INSIGHT_AGGREGATE_TYPE = "insight";

export const INSIGHT_PIPELINE_NAME = "insight_processing";

/** The release flag the inbox, its chrome and its procedures sit behind. */
export const INSIGHTS_FLAG = "release_insights";

/** On top of `INSIGHTS_FLAG`: a card's actions, comment and postpone, and the agent reads. */
export const INSIGHT_ACTIONS_FLAG = "release_insight_actions";

/**
 * The daily run pipeline's names. One aggregate per person and board, the project is the
 * tenant, and the schedule's setting and each run's request, start and outcome ride on its stream.
 * @see modules/insight/adrs/004-daily-run.md
 */
export const INSIGHT_DAILY_RUN_EVENT_TYPES = {
  CONFIGURED: "lw.insight.daily_schedule.configured",
  TURNED_OFF: "lw.insight.daily_schedule.turned_off",
  REARM_REQUESTED: "lw.insight.daily_schedule.rearm_requested",
  RUN_REQUESTED: "lw.insight.daily_schedule.run_requested",
  RUN_STARTED: "lw.insight.daily_schedule.run_started",
  RUN_SETTLED: "lw.insight.daily_schedule.run_settled",
} as const;

/** What changes a person's read of their daily run: its setting, run in flight and last run. */
export const INSIGHT_DAILY_RUN_SETTING_EVENT_TYPES = [
  INSIGHT_DAILY_RUN_EVENT_TYPES.CONFIGURED,
  INSIGHT_DAILY_RUN_EVENT_TYPES.TURNED_OFF,
  INSIGHT_DAILY_RUN_EVENT_TYPES.RUN_STARTED,
  INSIGHT_DAILY_RUN_EVENT_TYPES.RUN_SETTLED,
] as const;

export const INSIGHT_DAILY_RUN_COMMAND_TYPES = {
  CONFIGURE: "lw.insight.daily_schedule.configure",
  TURN_OFF: "lw.insight.daily_schedule.turn_off",
  REQUEST_REARM: "lw.insight.daily_schedule.request_rearm",
  REQUEST_RUN: "lw.insight.daily_schedule.request_run",
  RECORD_RUN_STARTED: "lw.insight.daily_schedule.record_run_started",
  SETTLE_RUN: "lw.insight.daily_schedule.settle_run",
} as const;

/** One calendar version for every event of the daily run pipeline. */
export const INSIGHT_DAILY_RUN_EVENT_VERSION = "2026-10-10";

export const INSIGHT_DAILY_SCHEDULE_PROJECTION_VERSION = "2026-12-18";

export const INSIGHT_RUN_IN_FLIGHT_PROJECTION_VERSION = "2026-11-19";

export const INSIGHT_DAILY_SCHEDULE_AGGREGATE_TYPE = "insight_daily_schedule";

export const INSIGHT_DAILY_RUN_PIPELINE_NAME = "insight_daily_run";
