import {
  insightRunBoardSchema,
  insightRunMaxInsightsSchema,
  insightRunOutcomeSchema,
  insightRunReasonSchema,
  insightScheduleOffReasonSchema,
  insightScheduleStateSchema,
} from "@langwatch/insight-contract";
import type { Prisma } from "@langwatch/prisma-client/generated";

import type { InsightDailyScheduleState } from "../../eventing/insight-daily-schedule.projection.ts";
import { lastRunQueriesFromColumn } from "./prisma.insight-run-queries.mapper.ts";

export type InsightDailyScheduleRow = Prisma.InsightDailyScheduleProjectionGetPayload<object>;

/**
 * The kind, the state, the outcome and both reasons are TEXT and the maximum an integer, so
 * the read narrows them back; an unknown one refuses loudly.
 */
export function dailyScheduleStateFromRow(row: InsightDailyScheduleRow): InsightDailyScheduleState {
  const board = insightRunBoardSchema.parse({
    kind: row.boardKind,
    id: row.boardId,
    name: row.boardName,
  });
  return {
    userId: row.userId,
    boardKind: board.kind,
    boardId: board.id,
    boardName: board.name,
    state: insightScheduleStateSchema.parse(row.state),
    offReason: row.offReason === null ? null : insightScheduleOffReasonSchema.parse(row.offReason),
    hour: row.hour,
    timezone: row.timezone,
    maxInsights:
      row.maxInsights === null ? null : insightRunMaxInsightsSchema.parse(row.maxInsights),
    instructions: row.instructions,
    lastRunId: row.lastRunId,
    lastRunAt: row.lastRunAt,
    lastRunOutcome:
      row.lastRunOutcome === null ? null : insightRunOutcomeSchema.parse(row.lastRunOutcome),
    lastRunReason:
      row.lastRunReason === null ? null : insightRunReasonSchema.parse(row.lastRunReason),
    lastRunFiled: row.lastRunFiled,
    lastRunRenewed: row.lastRunRenewed,
    ...lastRunQueriesFromColumn({ stored: row.lastRunQueries, runId: row.lastRunId }),
    lastRunConversationId: row.lastRunConversationId,
    conversationId: row.conversationId,
    consecutiveSkips: row.consecutiveSkips,
    skipStreakSlot: row.skipStreakSlot,
  };
}
