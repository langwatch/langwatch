/**
 * @vitest-environment node
 * A whole daily run with the real board check inside it; only the query executor, the stores,
 * Langy and the trace lookup are scripted. The project's only traces may be the runs' own.
 * @see modules/insight/specs/insight-daily-run-hardening.feature
 */

import { type AnalyticsApi, LangWatchQLInvalidQueryError } from "@langwatch/analytics-contract";
import type { InsightRunSettledEventData } from "@langwatch/insight-contract";
import type { LangyApi } from "@langwatch/langy-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { InsightRepository } from "../../repositories/insight.repository.ts";
import { InsightBoardCheckService } from "../insight-board-check.service.ts";
import type { InsightCommandsService } from "../insight-commands.service.ts";
import type { InsightDailyRunCommandsService } from "../insight-daily-run-commands.service.ts";
import { InsightDailyRunMetricsService } from "../insight-daily-run-metrics.service.ts";
import { InsightDailyRunService } from "../insight-daily-run.service.ts";
import type { InsightRolloutService } from "../insight-rollout.service.ts";
import type { InsightRunGateService } from "../insight-run-gate.service.ts";
import type { InsightRunQueryService } from "../insight-run-query.service.ts";

const BOARD = { kind: "dashboard", id: "dashboard-1", name: "Costs" } as const;
const RUN = {
  projectId: "project-1",
  scheduleId: "schedule-1",
  userId: "user-1",
  board: BOARD,
  maxInsights: 3 as const,
  runId: "run-1",
  slot: Date.UTC(2026, 9, 10, 9, 37),
  isFinalAttempt: false,
  // One more skipped day would turn the schedule off.
  skippedDaysBefore: 6,
};

type Analytics = Pick<
  AnalyticsApi,
  | "findLastOccurredAt"
  | "resolveRunCaller"
  | "executeLangWatchQL"
  | "mightJudgeLangWatchQL"
  | "findLangWatchQLUnseenAttributes"
>;
type Langy = Pick<
  LangyApi,
  "startUnattendedTurn" | "awaitTurnSettlement" | "stopTurn" | "findRunConversationIds"
>;
type Filed = Parameters<InsightCommandsService["fileInsight"]>[0];

function harness({ hasNewTraces }: { hasNewTraces: boolean }) {
  const filed: Filed[] = [];
  const settled: InsightRunSettledEventData[] = [];
  const started: string[] = [];
  const turnedOff: string[] = [];
  const langyAsked: string[] = [];
  const analytics = createApiFixture<Analytics>({
    // The runs' own traces are always there; another one only when the day had traffic.
    findLastOccurredAt: async ({ since, excludeConversationIds, excludeOrigins }) => {
      const leavesRunsOut = excludeConversationIds !== undefined || excludeOrigins !== undefined;
      return hasNewTraces || !leavesRunsOut ? [since] : [];
    },
    resolveRunCaller: async ({ projectId }) => ({
      project: { id: projectId, lwqlKey: "" },
      protections: { catalogue: { permissions: ["analytics:view"] } },
    }),
    mightJudgeLangWatchQL: () => false,
    executeLangWatchQL: async ({ sql }) => {
      if (sql === "SELECT broken") throw new LangWatchQLInvalidQueryError();
      return {
        columns: [],
        rows: [],
        statistics: { elapsedMs: 1, rowsRead: 0, bytesRead: 0, rowsReturned: 0 },
        diagnostics: [],
        followsTimeWindow: true,
        followsGranularity: true,
      };
    },
    findLangWatchQLUnseenAttributes: async () => [],
  });
  const insights = createApiFixture<Pick<InsightRepository, "findForReader">>({
    // The store lags: nothing filed is read back.
    findForReader: async () => [],
  });
  const insightCommands = createApiFixture<
    Pick<InsightCommandsService, "fileInsight" | "renewInsight">
  >({
    fileInsight: async (input) => void filed.push(input),
    renewInsight: async () => undefined,
  });
  const rollout = createApiFixture<Pick<InsightRolloutService, "isActionsEnabled">>({
    isActionsEnabled: async () => true,
  });
  const service = InsightDailyRunService.create({
    gate: createApiFixture<Pick<InsightRunGateService, "check">>({
      check: async () => ({
        ok: true,
        board: { id: BOARD.id, name: BOARD.name },
        widgets: [
          { id: "broken", name: "Cost per model", queries: [{ sql: "SELECT broken" }] },
          { id: "healthy", name: "Cost per day", queries: [{ sql: "SELECT healthy" }] },
        ],
        hasReceivedTraces: true,
        readsOwnProjectOnly: true,
      }),
    }),
    boardCheck: InsightBoardCheckService.create({
      analytics,
      insights,
      commands: insightCommands,
      rollout,
    }),
    langy: createApiFixture<Langy>({
      findRunConversationIds: async () => ["conversation-0"],
      startUnattendedTurn: async ({ idempotencyKey }) => {
        langyAsked.push(idempotencyKey);
        return { conversationId: "conversation-1", turnId: "turn-1" };
      },
      awaitTurnSettlement: async () => ({
        kind: "settled",
        settlement: {
          succeeded: true,
          outcome: "completed",
          text: "",
          messageId: "message-1",
          parts: [
            {
              type: "langy-card",
              blockId: "daily-insights",
              kind: "insights",
              provenance: "derived",
              card: { kind: "insights", blockId: "daily-insights", findings: [] },
            },
          ],
          error: null,
        },
      }),
      stopTurn: async () => undefined,
    }),
    insights,
    traces: analytics,
    queries: createApiFixture<Pick<InsightRunQueryService, "keepValid">>({
      keepValid: async ({ findings }) => [...findings],
    }),
    insightCommands,
    runCommands: createApiFixture<
      Pick<InsightDailyRunCommandsService, "recordRunStarted" | "settleRun" | "turnOffSchedule">
    >({
      recordRunStarted: async ({ runId }) => void started.push(runId),
      settleRun: async ({ tenantId: _tenantId, occurredAt: _occurredAt, ...data }) => {
        settled.push(data);
      },
      turnOffSchedule: async ({ scheduleId }) => void turnedOff.push(scheduleId),
    }),
    metrics: InsightDailyRunMetricsService.create(),
    rollout,
  });
  return { service, filed, settled, started, turnedOff, langyAsked };
}

const BROKEN_CARD = {
  findingKey: "board-check:widget:broken:rejected",
  board: { id: BOARD.id, name: BOARD.name, widget: { id: "broken", name: "Cost per model" } },
};

describe("given a board with one broken widget and one healthy one", () => {
  /** @scenario "A widget whose query is broken gets a card that says why" */
  it("files the broken widget's card and settles as filed on a day with no new traces, without Langy", async () => {
    const { service, filed, settled, started, turnedOff, langyAsked } = harness({
      hasNewTraces: false,
    });

    await service.run(RUN);

    expect(filed).toEqual([expect.objectContaining(BROKEN_CARD)]);
    expect(settled).toEqual([
      expect.objectContaining({ outcome: "filed", reason: null, filedCount: 1 }),
    ]);
    expect(langyAsked).toEqual([]);
    expect(started).toEqual([]);
    expect(turnedOff).toEqual([]);
  });

  /** @scenario "A widget whose query is broken gets a card that says why" */
  it("files the broken widget's card and still asks Langy on a day with new traces", async () => {
    const { service, filed, settled, started, turnedOff, langyAsked } = harness({
      hasNewTraces: true,
    });

    await service.run(RUN);

    expect(filed).toEqual([expect.objectContaining(BROKEN_CARD)]);
    expect(langyAsked).toEqual(["insight-daily-run:schedule-1:run-1"]);
    expect(started).toEqual([RUN.runId]);
    expect(settled).toEqual([
      expect.objectContaining({ outcome: "filed", reason: null, filedCount: 1 }),
    ]);
    expect(turnedOff).toEqual([]);
  });
});
