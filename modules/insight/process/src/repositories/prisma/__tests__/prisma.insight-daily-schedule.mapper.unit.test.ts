/**
 * @vitest-environment node
 * The daily run row as Postgres holds it: how a row's writing notes read, and how a row folded
 * before the column existed reads.
 * @see modules/insight/specs/insight-daily-run.feature
 */

import { describe, expect, it } from "vitest";

import {
  dailyScheduleStateFromRow,
  type InsightDailyScheduleRow,
} from "../prisma.insight-daily-schedule.mapper.ts";

const AT = Date.UTC(2026, 9, 10, 9, 37);

/** What the additive migration leaves on a row folded before it: a NULL. */
const ROW_BEFORE_NOTES: InsightDailyScheduleRow = {
  id: "schedule-1",
  projectId: "project-1",
  userId: "user-1",
  boardKind: "dashboard",
  boardId: "dashboard-1",
  boardName: "Costs",
  state: "on",
  offReason: null,
  hour: 9,
  timezone: "Europe/Amsterdam",
  maxInsights: 3,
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
  createdAt: AT,
  updatedAt: AT,
  occurredAt: AT,
  acceptedAt: AT,
  lastEventId: "event-1",
  projectionVersion: "2026-10-10",
};

describe("given a daily run row", () => {
  /** @scenario "Writing notes fold onto the schedule's row" */
  it("reads the notes the row holds", () => {
    const state = dailyScheduleStateFromRow({ ...ROW_BEFORE_NOTES, instructions: "Shorter." });

    expect(state.instructions).toBe("Shorter.");
  });

  /** @scenario "Writing notes fold onto the schedule's row" */
  it("reads a row folded before notes existed as no notes", () => {
    const state = dailyScheduleStateFromRow(ROW_BEFORE_NOTES);

    expect(state).toMatchObject({ hour: 9, maxInsights: 3, instructions: null });
  });
});
