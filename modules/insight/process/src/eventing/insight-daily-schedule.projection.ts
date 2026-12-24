/**
 * One person's run on one board, folded onto its row: whose it is, which board, what they
 * chose for it and how the last run ended. The row is keyed by the schedule id, which is also
 * its aggregate id.
 */

import type { StateProjectionDefinition, StateProjectionStore } from "@langwatch/eventing";
import {
  INSIGHT_DAILY_RUN_EVENT_TYPES,
  INSIGHT_DAILY_SCHEDULE_PROJECTION_VERSION,
  type InsightRunBoard,
  type InsightRunMaxInsights,
  type InsightRunOutcome,
  type InsightRunQueryCounts,
  type InsightRunReason,
  type InsightScheduleOffReason,
  type InsightScheduleState,
} from "@langwatch/insight-contract";

import { isOwnScheduleId, toKnownFiledCount } from "../rules/insight-daily-run.rules.ts";
import { foldSkipStreak } from "../rules/insight-daily-skip-streak.rules.ts";
import type { InsightDailyRunEvent } from "./insight-daily-run.events.ts";

export interface InsightDailyScheduleState {
  readonly userId: string;
  readonly boardKind: InsightRunBoard["kind"];
  readonly boardId: string;
  readonly boardName: string;
  /** `undecided` until the person turned the run on or said no to it. */
  readonly state: InsightScheduleState;
  /** Why the system turned it off; null while it is on, and when the person turned it off. */
  readonly offReason: InsightScheduleOffReason | null;
  /** What they last chose, kept while the run is off; null until they turned it on once. */
  readonly hour: number | null;
  readonly timezone: string | null;
  readonly maxInsights: InsightRunMaxInsights | null;
  /** The person's writing notes for the run; null when they wrote none. */
  readonly instructions: string | null;
  /** The last run that settled; every field is null until one did. */
  readonly lastRunId: string | null;
  /** Epoch milliseconds. */
  readonly lastRunAt: number | null;
  readonly lastRunOutcome: InsightRunOutcome | null;
  readonly lastRunReason: InsightRunReason | null;
  readonly lastRunFiled: number | null;
  /** How many insights the run found still true and renewed. */
  readonly lastRunRenewed: number | null;
  /** How the run's queries ended; null when it did not count them. */
  readonly lastRunQueries: InsightRunQueryCounts | null;
  readonly lastRunConversationId: string | null;
  /** Where a card's actions post: the first conversation a settled run named, then kept. */
  readonly conversationId: string | null;
  /** The scheduled days in a row whose run ended skipped, and the slot of the newest counted. */
  readonly consecutiveSkips: number;
  readonly skipStreakSlot: number | null;
}

const INITIAL_INSIGHT_DAILY_SCHEDULE_STATE: InsightDailyScheduleState = {
  userId: "",
  boardKind: "dashboard",
  boardId: "",
  boardName: "",
  state: "undecided",
  offReason: null,
  hour: null,
  timezone: null,
  maxInsights: null,
  instructions: null,
  lastRunId: null,
  lastRunAt: null,
  lastRunOutcome: null,
  lastRunReason: null,
  lastRunFiled: null,
  lastRunRenewed: null,
  lastRunQueries: null,
  lastRunConversationId: null,
  conversationId: null,
  consecutiveSkips: 0,
  skipStreakSlot: null,
};

/** Whether the event leaves the row as it is: no event of the row's, or one it does not take. */
function leavesRow(state: InsightDailyScheduleState, event: InsightDailyRunEvent): boolean {
  switch (event.type) {
    case INSIGHT_DAILY_RUN_EVENT_TYPES.CONFIGURED:
      return false;
    case INSIGHT_DAILY_RUN_EVENT_TYPES.TURNED_OFF:
      // A run that found its board gone turns off a schedule that is on, and decides no other.
      return event.data.by === "system" && state.state !== "on";
    case INSIGHT_DAILY_RUN_EVENT_TYPES.RUN_SETTLED:
      // Delivery is at least once: a run settled again keeps the outcome it first recorded.
      return state.lastRunId === event.data.runId;
    default:
      return true;
  }
}

/** What the event writes on the row it changes. */
function changeOf(
  state: InsightDailyScheduleState,
  event: InsightDailyRunEvent,
): Partial<InsightDailyScheduleState> {
  switch (event.type) {
    case INSIGHT_DAILY_RUN_EVENT_TYPES.CONFIGURED: {
      const { hour, timezone, maxInsights } = event.data;
      const instructions = event.data.instructions ?? null;
      // The person looked at it: the reason it was off is gone and its skipped days start over.
      return {
        state: "on",
        offReason: null,
        hour,
        timezone,
        maxInsights,
        instructions,
        consecutiveSkips: 0,
      };
    }
    case INSIGHT_DAILY_RUN_EVENT_TYPES.TURNED_OFF:
      return { state: "off", offReason: event.data.reason };
    case INSIGHT_DAILY_RUN_EVENT_TYPES.RUN_SETTLED: {
      const streak = foldSkipStreak({
        streak: { count: state.consecutiveSkips, slot: state.skipStreakSlot },
        run: event.data,
      });
      return {
        lastRunId: event.data.runId,
        lastRunAt: event.occurredAt,
        lastRunOutcome: event.data.outcome,
        lastRunReason: event.data.reason,
        lastRunFiled: toKnownFiledCount(event.data),
        lastRunRenewed: event.data.renewedCount,
        lastRunQueries: event.data.queries ?? null,
        lastRunConversationId: event.data.conversationId,
        conversationId: state.conversationId ?? event.data.conversationId,
        consecutiveSkips: streak.count,
        skipStreakSlot: streak.slot,
      };
    }
    default:
      return {};
  }
}

export function applyInsightDailyRunEvent(
  state: InsightDailyScheduleState,
  event: InsightDailyRunEvent,
): InsightDailyScheduleState {
  if (leavesRow(state, event)) return state;
  const { userId, board } = event.data;
  // A row is its own person's and board's: an event that names another's schedule is not theirs.
  const owner = { projectId: String(event.tenantId), userId, board };
  if (!isOwnScheduleId({ scheduleId: event.aggregateId, ...owner })) return state;
  return {
    ...state,
    userId,
    boardKind: board.kind,
    boardId: board.id,
    boardName: board.name,
    ...changeOf(state, event),
  };
}

export function createInsightDailyScheduleProjection(deps: {
  store: StateProjectionStore<InsightDailyScheduleState>;
}): StateProjectionDefinition<InsightDailyScheduleState, InsightDailyRunEvent> {
  return {
    name: "insightDailySchedule",
    version: INSIGHT_DAILY_SCHEDULE_PROJECTION_VERSION,
    // A run's start is the run in flight row's (`insight-run-in-flight.projection.ts`).
    eventTypes: [
      INSIGHT_DAILY_RUN_EVENT_TYPES.CONFIGURED,
      INSIGHT_DAILY_RUN_EVENT_TYPES.TURNED_OFF,
      INSIGHT_DAILY_RUN_EVENT_TYPES.RUN_SETTLED,
    ],
    init: () => INITIAL_INSIGHT_DAILY_SCHEDULE_STATE,
    apply: applyInsightDailyRunEvent,
    store: deps.store,
    key: (event) => event.aggregateId,
  };
}
