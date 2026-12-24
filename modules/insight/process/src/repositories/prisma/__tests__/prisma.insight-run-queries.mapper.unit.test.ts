/**
 * @vitest-environment node
 * A run's query counts as both rows hold them: stored with the run they belong to, so counts a
 * worker that does not write them left behind never read as a later run's.
 * @see modules/insight/specs/insight-daily-run-hardening.feature
 */

import { describe, expect, it } from "vitest";

import { dailyScheduleStateFromRow } from "../prisma.insight-daily-schedule.mapper.ts";
import { runInFlightStateFromRow } from "../prisma.insight-run-in-flight.mapper.ts";
import { lastRunQueriesColumn } from "../prisma.insight-run-queries.mapper.ts";

const AT = Date.UTC(2026, 11, 24, 9, 37);
const COUNTS = { tried: 3, failed: 1, unconfirmed: 1 };
const CURSOR = {
  createdAt: AT,
  updatedAt: AT,
  occurredAt: AT,
  acceptedAt: AT,
  lastEventId: "event-1",
  projectionVersion: "2026-10-10",
};

const scheduleRow = ({
  lastRunId,
  lastRunQueries,
}: {
  lastRunId: string;
  lastRunQueries: unknown;
}) => ({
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
  lastRunId,
  lastRunAt: AT,
  lastRunOutcome: "nothing",
  lastRunReason: null,
  lastRunFiled: 0,
  lastRunRenewed: 0,
  lastRunQueries: lastRunQueries as never,
  lastRunConversationId: null,
  conversationId: null,
  consecutiveSkips: 0,
  skipStreakSlot: null,
  ...CURSOR,
});

const inFlightRow = ({
  lastSettledRunId,
  lastRunQueries,
}: {
  lastSettledRunId: string;
  lastRunQueries: unknown;
}) => ({
  id: "schedule-1",
  projectId: "project-1",
  runId: null,
  conversationId: null,
  startedAt: null,
  lastSettledRunId,
  lastRunAt: AT,
  lastRunOutcome: "nothing",
  lastRunReason: null,
  lastRunFiled: 0,
  lastRunRenewed: 0,
  lastRunQueries: lastRunQueries as never,
  lastRunConversationId: null,
  newestRunId: lastSettledRunId,
  newestRunSlot: null,
  newestRunSince: null,
  lastSettledRunSlot: null,
  lastSettledRunSince: null,
  lastSettledRunStartedAt: null,
  overtakenRunId: null,
  overtakenRunStartedAt: null,
  ...CURSOR,
});

describe("given a run's query counts on its rows", () => {
  /** @scenario "A row's query counts belong to the run that wrote them" */
  it("stores the counts with the run they belong to", () => {
    expect(lastRunQueriesColumn({ queries: COUNTS, runId: "run-2" })).toEqual({
      ...COUNTS,
      runId: "run-2",
    });
  });

  /** @scenario "A row's query counts belong to the run that wrote them" */
  it("reads the counts when they belong to the row's last run", () => {
    const stored = { ...COUNTS, runId: "run-2" };

    expect(
      dailyScheduleStateFromRow(scheduleRow({ lastRunId: "run-2", lastRunQueries: stored }))
        .lastRunQueries,
    ).toEqual(COUNTS);
    expect(
      runInFlightStateFromRow(inFlightRow({ lastSettledRunId: "run-2", lastRunQueries: stored }))
        .lastRunQueries,
    ).toEqual(COUNTS);
  });

  /** @scenario "A row's query counts belong to the run that wrote them" */
  it("reads no counts when a later run settled without writing its own", () => {
    const stored = { ...COUNTS, runId: "run-1" };

    expect(
      dailyScheduleStateFromRow(scheduleRow({ lastRunId: "run-2", lastRunQueries: COUNTS }))
        .lastRunQueries,
    ).toBeNull();
    expect(
      dailyScheduleStateFromRow(scheduleRow({ lastRunId: "run-2", lastRunQueries: stored }))
        .lastRunQueries,
    ).toBeNull();
    expect(
      runInFlightStateFromRow(inFlightRow({ lastSettledRunId: "run-2", lastRunQueries: stored }))
        .lastRunQueries,
    ).toBeNull();
  });

  /** @scenario "A row's query counts belong to the run that wrote them" */
  it("reads no counts, and still reads the row, when its stored counts are malformed", () => {
    const malformed = { tried: "three", runId: "run-2" };

    expect(
      dailyScheduleStateFromRow(scheduleRow({ lastRunId: "run-2", lastRunQueries: malformed })),
    ).toMatchObject({ lastRunId: "run-2", lastRunQueries: null });
    expect(
      runInFlightStateFromRow(inFlightRow({ lastSettledRunId: "run-2", lastRunQueries: malformed }))
        .lastRunQueries,
    ).toBeNull();
  });
});
