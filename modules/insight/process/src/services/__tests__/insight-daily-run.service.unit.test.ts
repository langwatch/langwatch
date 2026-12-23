/**
 * @vitest-environment node
 * The run's own deadline, which the installed module reads from its config (25 minutes by
 * default): here it is a few milliseconds, over a turn that never settles. And the outcome of
 * a turn that settled with no finding, by whether its queries ran.
 * @see modules/insight/specs/insight-daily-run.feature
 * @see modules/insight/specs/insight-daily-run-hardening.feature
 */

import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { InsightRunSettledEventData } from "@langwatch/insight-contract";
import type { LangyApi, LangyMessagePart } from "@langwatch/langy-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { InsightRepository } from "../../repositories/insight.repository.ts";
import type { InsightBoardCheckService } from "../insight-board-check.service.ts";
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
};

type Langy = Pick<
  LangyApi,
  "startUnattendedTurn" | "awaitTurnSettlement" | "stopTurn" | "findRunConversationIds"
>;

/** A turn that never settles: the wait ends only when the caller's signal does. */
const neverSettles: Langy["awaitTurnSettlement"] = ({ signal }) =>
  new Promise((resolve) => {
    signal.addEventListener("abort", () => resolve({ kind: "stopped" }), { once: true });
  });

const EMPTY_CARD: LangyMessagePart = {
  type: "langy-card",
  blockId: "daily-insights",
  kind: "insights",
  provenance: "derived",
  card: { kind: "insights", blockId: "daily-insights", findings: [] },
};

/** A turn that ran one query and answered an insights card with no findings. */
const settlesEmptyAfter = (query: LangyMessagePart): Langy["awaitTurnSettlement"] => {
  const queried: LangyMessagePart = {
    type: "tool-bash",
    toolCallId: "call-1",
    input: { command: 'langwatch query "SELECT 1" --format json' },
    ...query,
  };
  return async () => ({
    kind: "settled",
    settlement: {
      succeeded: true,
      outcome: "completed",
      text: "",
      messageId: "message-1",
      parts: [queried, EMPTY_CARD],
      error: null,
    },
  });
};

function harness({
  stopTurn,
  awaitTurnSettlement = neverSettles,
}: Partial<Pick<Langy, "stopTurn" | "awaitTurnSettlement">> = {}) {
  const settled: InsightRunSettledEventData[] = [];
  const stopped: unknown[] = [];
  const filed: unknown[] = [];
  const service = InsightDailyRunService.create({
    gate: createApiFixture<Pick<InsightRunGateService, "check">>({
      check: async () => ({
        ok: true,
        board: { id: BOARD.id, name: BOARD.name },
        widgets: [{ id: "widget-cost", name: "Cost per day", queries: [] }],
        hasReceivedTraces: true,
        readsOwnProjectOnly: true,
      }),
    }),
    boardCheck: createApiFixture<Pick<InsightBoardCheckService, "check">>({
      check: async () => 0,
    }),
    langy: createApiFixture<Langy>({
      findRunConversationIds: async () => [],
      startUnattendedTurn: async () => ({ conversationId: "conversation-1", turnId: "turn-1" }),
      awaitTurnSettlement,
      stopTurn:
        stopTurn ??
        (async (input) => {
          stopped.push(input);
        }),
    }),
    insights: createApiFixture<Pick<InsightRepository, "findForReader">>({
      findForReader: async () => [],
    }),
    traces: createApiFixture<Pick<AnalyticsApi, "findLastOccurredAt">>({
      findLastOccurredAt: async ({ since }) => [since],
    }),
    metrics: InsightDailyRunMetricsService.create(),
    rollout: createApiFixture<Pick<InsightRolloutService, "isActionsEnabled">>({
      isActionsEnabled: async () => true,
    }),
    queries: createApiFixture<Pick<InsightRunQueryService, "keepValid">>({
      keepValid: async ({ findings }) => [...findings],
    }),
    insightCommands: createApiFixture<Pick<InsightCommandsService, "fileInsight" | "renewInsight">>(
      {
        fileInsight: async (input) => void filed.push(input),
      },
    ),
    runCommands: createApiFixture<
      Pick<InsightDailyRunCommandsService, "recordRunStarted" | "settleRun" | "turnOffSchedule">
    >({
      recordRunStarted: async () => undefined,
      settleRun: async ({ tenantId: _tenantId, occurredAt: _occurredAt, ...data }) => {
        settled.push(data);
      },
    }),
    turnDeadlineMs: 20,
  });
  return { service, settled, stopped, filed };
}

describe("given Langy's turn outlasts the run's deadline", () => {
  /** @scenario "A turn that does not finish in time is stopped and recorded as failed" */
  it("stops the turn and records the run as failed with the reason timeout", async () => {
    const { service, settled, stopped, filed } = harness();

    await service.run(RUN);

    expect(stopped).toEqual([
      {
        projectId: "project-1",
        userId: "user-1",
        conversationId: "conversation-1",
        turnId: "turn-1",
      },
    ]);
    expect(settled).toEqual([
      {
        scheduleId: "schedule-1",
        userId: "user-1",
        board: BOARD,
        runId: "run-1",
        slot: RUN.slot,
        outcome: "failed",
        reason: "timeout",
        filedCount: 0,
        renewedCount: 0,
        conversationId: "conversation-1",
        idLayout: "v2",
      },
    ]);
    expect(filed).toEqual([]);
  });

  /** @scenario "A new run's outcome records the v2 key layout" */
  it("names the v2 key layout on the outcome it records", async () => {
    const { service, settled } = harness();

    await service.run(RUN);

    expect(settled.map(({ idLayout }) => idLayout)).toEqual(["v2"]);
  });

  it("records the outcome even when the turn cannot be stopped", async () => {
    const { service, settled } = harness({
      stopTurn: async () => {
        throw new Error("the worker is gone");
      },
    });

    await service.run(RUN);

    expect(settled).toEqual([expect.objectContaining({ outcome: "failed", reason: "timeout" })]);
  });
});

describe("given Langy's turn settled with no finding", () => {
  /** @scenario "A run whose every query failed is recorded as failed, not as nothing" */
  it.each([
    ["ended in an error", { state: "output-error", errorText: "Command exited with code 1" }],
    [
      "printed an error document",
      {
        state: "output-available",
        output: '{"ok": false, "error": {"code": "lwql_unparseable", "message": "no"}}',
      },
    ],
  ])("records the run as failed with bad_output when its query %s", async (_what, query) => {
    const { service, settled, filed } = harness({ awaitTurnSettlement: settlesEmptyAfter(query) });

    await service.run(RUN);

    expect(settled).toEqual([
      expect.objectContaining({
        outcome: "failed",
        reason: "bad_output",
        filedCount: 0,
        conversationId: "conversation-1",
      }),
    ]);
    expect(filed).toEqual([]);
  });

  /** @scenario "A quiet day whose queries ran is recorded as nothing" */
  it("records the run as nothing when its query ran", async () => {
    const { service, settled } = harness({
      awaitTurnSettlement: settlesEmptyAfter({ state: "output-available", output: '{"rows": []}' }),
    });

    await service.run(RUN);

    expect(settled).toEqual([expect.objectContaining({ outcome: "nothing", reason: null })]);
  });
});
