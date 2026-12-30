/**
 * @vitest-environment node
 * A run's start and a lost run's outcome on one schedule, through the installed pipeline (ADR-004).
 * @see modules/insight/specs/insight-daily-run.feature
 */

import {
  INSIGHT_DAILY_RUN_EVENT_TYPES,
  INSIGHT_DAILY_RUN_PIPELINE_NAME,
} from "@langwatch/insight-contract";
import { nowInstant } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  BOARD,
  installDailyRuns,
  type InstalledDailyRuns,
  MEMBER,
} from "../../app/__tests__/insight-daily-run.fixture.ts";
import { PROJECT } from "../../app/__tests__/insight.fixture.ts";
import { buildInsightDailyRunPipeline } from "../insight-daily-run.pipeline.ts";

const { CONFIGURED, RUN_STARTED, RUN_SETTLED } = INSIGHT_DAILY_RUN_EVENT_TYPES;
const NEWER_RUN = "run-newer";
const LOST_RUN = "run-lost";

function commandNamed(name: string) {
  const pipeline = buildInsightDailyRunPipeline({
    scheduleStore: {} as never,
    runInFlightStore: {} as never,
    runs: {} as never,
    reconcile: {} as never,
    audit: {} as never,
    cleanup: {} as never,
    retention: { resolve: () => Promise.resolve(null) },
  });
  const entry = pipeline.commands.find((command) => command.definition.name === name);
  if (!entry) throw new Error(`no command registered as "${name}"`);
  return entry;
}

/** A lost run's outcome that a run records must land before that run's own start. */
const RUN_COMMANDS = ["recordRunStarted", "settleRun"] as const;

describe("given the daily run pipeline", () => {
  describe("when the commands that record a run's start and outcome are registered", () => {
    it.each(RUN_COMMANDS)("%s serializes on the schedule, with no lane override", (name) => {
      const { options } = commandNamed(name).definition;

      expect(options?.serializeByAggregate).toBe(true);
      expect(options?.getGroupKey).toBeUndefined();
    });
  });
});

describe("given a board that is on, and the installed daily run pipeline", () => {
  let daily: InstalledDailyRuns;

  beforeEach(async () => {
    daily = await installDailyRuns();
    await daily.app.configureDailyRun({
      projectId: PROJECT,
      userId: MEMBER,
      board: BOARD,
      hour: 9,
      timezone: "UTC",
      maxInsights: 3,
    });
  });

  afterEach(() => daily.stop());

  describe("when a newer run's start, then a lost run's outcome, are sent for the schedule", () => {
    /** @scenario "A run's start and its outcome share one queue per schedule" */
    it("stores both in the order they were sent, and keeps the newer run in flight", async () => {
      const { recordRunStarted, settleRun } = daily.eventing.getPipeline(
        INSIGHT_DAILY_RUN_PIPELINE_NAME,
      ).commands;
      if (!recordRunStarted || !settleRun) throw new Error("The run's commands are not registered");
      const now = nowInstant().epochMilliseconds;
      const lostSince = now - 1_000;
      const envelope = { tenantId: PROJECT, occurredAt: now };
      const schedule = { scheduleId: daily.scheduleIdOf(), userId: MEMBER, board: BOARD };

      await recordRunStarted.send({
        ...envelope,
        ...schedule,
        runId: NEWER_RUN,
        slot: now,
        since: now,
        conversationId: "conversation-newer",
        turnId: "turn-newer",
      });
      await settleRun.send({
        ...envelope,
        ...schedule,
        runId: LOST_RUN,
        slot: lostSince,
        since: lostSince,
        outcome: "failed",
        reason: "timeout",
        filedCount: 0,
        renewedCount: 0,
        conversationId: null,
        idLayout: "v2",
      });

      expect(await daily.runEventsOf()).toEqual([CONFIGURED, RUN_STARTED, RUN_SETTLED]);
      expect(await daily.outcomesOf()).toEqual([
        { runId: LOST_RUN, outcome: "failed", reason: "timeout" },
      ]);
      const setting = await daily.app.getDailyRunSetting({
        projectId: PROJECT,
        userId: MEMBER,
        board: BOARD,
      });
      expect(setting.runInFlight).toEqual({
        runId: NEWER_RUN,
        conversationId: "conversation-newer",
        startedAt: now,
      });
    });
  });
});
