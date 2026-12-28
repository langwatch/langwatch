import { moduleApi } from "@langwatch/module";

import type {
  ConfigureInsightDailyRunInput,
  InsightBoardDailyRun,
  InsightBoardDailyRunScope,
  InsightDailyRun,
  InsightDailyRunRequested,
  InsightDailyRunSetting,
  InsightOperatorDailySchedule,
  RequestInsightDailyRunInput,
  TurnOffInsightDailyRunInput,
} from "./insight-daily-run.ts";
import type {
  CommentOnInsightInput,
  FileInsightInput,
  FileTeamInsightInput,
  FindInsightsBySourceInput,
  GetInsightReactionsInput,
  InsightActionRun,
  InsightClicker,
  InsightCommentSent,
  InsightEntry,
  InsightReactions,
  InsightRecord,
  PostponeInsightInput,
  RunInsightActionInput,
} from "./insight.ts";

/** Who is asking. A personal insight is read and acted on by its owner alone. */
type Reader = { userId: string };

/**
 * Each person's own insights in a project, and its team insights. Every operation refuses with
 * `insights_not_enabled` while `release_insights` is off; another person's insight answers
 * `insight_not_found`, as an unknown id does. Team reads name no reader (ADR-006, 14 and 15).
 */
export interface InsightApi {
  /** The reader's own insights in the project, newest first, each with their own state. */
  findInsights(input: { projectId: string } & Reader): Promise<InsightEntry[]>;
  /** The project's newest team insights, each with the reader's own state (ADR-006, 1 and 4). */
  findTeamInsights(input: { projectId: string } & Reader): Promise<InsightEntry[]>;
  /** Files an insight the reader owns; the answer is the entry as their inbox will show it. */
  fileInsight(input: FileInsightInput & Reader): Promise<InsightEntry>;
  /**
   * Files a team insight from a team Langy turn, the project's and nobody's. Its turn source is
   * read from the turn, never from the input; one already filed with that source is renewed. Any
   * bad action refuses it whole with `validation_error`, naming each in `meta.fieldErrors`.
   */
  fileTeamInsight(input: FileTeamInsightInput): Promise<InsightRecord>;
  /** Ids of another person's insights are skipped, like ids no insight has. */
  markInsightsSeen(
    input: { projectId: string; insightIds: readonly string[] } & Reader,
  ): Promise<void>;
  /** "Mark done": moves the insight to the reader's Archived folder. */
  archiveInsight(input: { projectId: string; insightId: string } & Reader): Promise<void>;
  /** "Still relevant": back in the reader's inbox, whatever its validity says. */
  keepInsight(input: { projectId: string; insightId: string } & Reader): Promise<void>;
  /**
   * A click on a card's action: the stored prompt is posted to Langy as the clicker, once per
   * click id; an empty prompt only marks the insight done. This, comment, postpone and both agent
   * reads also refuse with `insight_actions_not_enabled` while `release_insight_actions` is off.
   */
  runInsightAction(
    input: RunInsightActionInput & Reader & { clicker: InsightClicker },
  ): Promise<InsightActionRun>;
  /** Posts the reader's comment on the insight to Langy as them, once per click id. */
  commentOnInsight(
    input: CommentOnInsightInput & Reader & { clicker: InsightClicker },
  ): Promise<InsightCommentSent>;
  /** Out of the reader's Inbox and unread count for the chosen days; "Still relevant" undoes it. */
  postponeInsight(input: PostponeInsightInput & Reader): Promise<void>;
  /**
   * Each member's opened, reacted and acted on the project's team insights the filters match,
   * one entry each. A personal insight, or another project's, is left out like an unknown id.
   */
  getReactions(input: GetInsightReactionsInput): Promise<InsightReactions[]>;
  /** One team insight's reactions; a personal or another project's answers `insight_not_found`. */
  getInsightReactions(input: { projectId: string; insightId: string }): Promise<InsightReactions>;
  /** The project's insights filed from this turn source, kind and ref matched exactly. */
  findBySource(input: FindInsightsBySourceInput): Promise<InsightRecord[]>;
  /** The reader's own insights, for an outside agent reading them by REST or MCP. */
  listInsightsForAgent(input: { projectId: string } & Reader): Promise<InsightEntry[]>;
  /** One of the reader's own insights or a team insight, by id, for an outside agent. */
  getInsightForAgent(
    input: { projectId: string; insightId: string } & Reader,
  ): Promise<InsightEntry>;
  /**
   * Asks for one daily insights run now, for a person on a board. The answer names the request,
   * never a run: the worker starts none for it while a run is in flight for that board.
   */
  requestDailyRun(input: RequestInsightDailyRunInput): Promise<{ requestId: string }>;
  /**
   * The reader's own Run now: the same request, refused with `validation_error` unless their
   * daily run on the board is on.
   */
  runDailyRunNow(input: RequestInsightDailyRunInput): Promise<InsightDailyRunRequested>;
  /** The reader's own runs in the project, one per board, each with how its last run ended. */
  findDailyRuns(input: { projectId: string } & Reader): Promise<InsightDailyRun[]>;
  /**
   * The reader's own daily run on every board they have one on in the project, each with its
   * setting as {@link getDailyRunSetting} reads it: the inbox names a run that did not end well.
   */
  findDailyRunSettings(input: { projectId: string } & Reader): Promise<InsightBoardDailyRun[]>;
  /** The reader's own daily run on one board: `undecided` until they turned it on or off. */
  getDailyRunSetting(input: InsightBoardDailyRunScope & Reader): Promise<InsightDailyRunSetting>;
  /**
   * Turns the reader's daily run on for a board, or changes its hour, zone or maximum. A stored
   * board the reader cannot open answers `dashboard_not_found`, like one that does not exist.
   */
  configureDailyRun(input: ConfigureInsightDailyRunInput & Reader): Promise<void>;
  /** Turns the reader's daily run off for a board. */
  turnOffDailyRun(input: TurnOffInsightDailyRunInput & Reader): Promise<void>;
  /**
   * Every person's daily run that is on or off, in every project, for the operator's list: the
   * ones that are on first. It names no reader and asks no flag; its door asks the operator.
   */
  findOperatorDailySchedules(input: { limit: number }): Promise<InsightOperatorDailySchedule[]>;
}

export const InsightApi = moduleApi<InsightApi>()("insight");
