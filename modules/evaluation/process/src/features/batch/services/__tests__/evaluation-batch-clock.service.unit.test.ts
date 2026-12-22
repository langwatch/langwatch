import { TOPIC_CLUSTERING_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";
/** @see modules/evaluation/specs/online-evaluation-batch-level.feature */
import type { MonitorApi, MonitorBatchSchedule } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryEvaluationBatchWindowRepository } from "../../../../repositories/memory/memory.evaluation-batch-window.repository.ts";
import { BATCH_STALE_REASON } from "../../../../rules/evaluation-batch.rules.ts";
import { EvaluationBatchClockService } from "../evaluation-batch-clock.service.ts";

const NOW = Date.parse("2026-12-18T15:00:00.000Z");
const LATEST_END = Date.parse("2026-12-18T00:00:00.000Z");
const DAILY = { cron: "0 0 * * *", timezone: "UTC" };

function scheduleOf(id: string, projectId: string): MonitorBatchSchedule {
  return { id, projectId, schedule: DAILY };
}

async function clockOver(input: {
  schedules: MonitorBatchSchedule[];
  flagOn: Set<string>;
  onSettled?: (isOn: (projectId: string, monitorId: string) => Promise<boolean>) => Promise<void>;
}) {
  const windows = MemoryEvaluationBatchWindowRepository.create();
  await windows.claim({
    projectId: "project-ran",
    monitorId: "monitor-ran",
    periodStartMs: LATEST_END - 86_400_000,
    periodEndMs: LATEST_END,
    nowMs: LATEST_END,
  });
  const flagReads: string[] = [];
  const settled: { monitorIds: readonly string[]; nowMs: number }[] = [];
  const clock = EvaluationBatchClockService.create({
    runner: { runMonitor: async () => undefined },
    monitors: createApiFixture<MonitorApi>({
      listBatchSchedules: async ({ afterId }) => (afterId ? [] : input.schedules),
    }),
    windows,
    flag: {
      isOn: async (projectId) => {
        flagReads.push(projectId);
        return input.flagOn.has(projectId);
      },
    },
    settle: {
      reportSettled: async ({ monitorIds, isOn, nowMs }) => {
        settled.push({ monitorIds, nowMs });
        await input.onSettled?.(isOn);
      },
    },
    stuckRuns: { sweep: async () => 0 },
  });
  return { clock, flagReads, windows, settled };
}

describe("the batch clock", () => {
  /** @scenario "The clock sends one run per batch evaluation with a window due" */
  it("sends one run, up to the latest closed window, for the evaluation with one due", async () => {
    const { clock } = await clockOver({
      schedules: [
        scheduleOf("monitor-ran", "project-ran"),
        scheduleOf("monitor-new", "project-new"),
      ],
      flagOn: new Set(["project-ran", "project-new"]),
    });

    const runs = await clock.findDueRuns({ nowMs: NOW });

    expect(runs).toEqual([
      { tenantId: "project-new", monitorId: "monitor-new", dueEndMs: LATEST_END, occurredAt: NOW },
    ]);
  });

  /** @scenario "The clock records a window stuck for over an hour even when no new window is due" */
  it("records a window claimed over an hour ago as failed, and sends no run for it", async () => {
    const { clock, windows } = await clockOver({
      schedules: [scheduleOf("monitor-ran", "project-ran")],
      flagOn: new Set(["project-ran"]),
    });

    const runs = await clock.findDueRuns({ nowMs: NOW });

    expect(runs).toEqual([]);
    expect(
      await windows.findRecent({ projectId: "project-ran", monitorId: "monitor-ran", limit: 5 }),
    ).toEqual([
      expect.objectContaining({
        periodEndMs: LATEST_END,
        status: "failed",
        error: BATCH_STALE_REASON,
      }),
    ]);
  });

  /** @scenario "Without the flag a batch evaluation runs no window" */
  it("sends no run for a project with the editor flag off, reading the flag once per project", async () => {
    const { clock, flagReads } = await clockOver({
      schedules: [scheduleOf("monitor-a", "project-off"), scheduleOf("monitor-b", "project-off")],
      flagOn: new Set(),
    });

    const runs = await clock.findDueRuns({ nowMs: NOW });

    expect(runs).toEqual([]);
    expect(flagReads).toEqual(["project-off"]);
  });

  /** @scenario "A topic clustering batch evaluation runs whatever the editor flag says" */
  it("sends a run for a topic clustering batch with the flag off, and records its settled windows", async () => {
    const settledFor: boolean[] = [];
    const { clock } = await clockOver({
      schedules: [
        {
          ...scheduleOf("monitor-topics", "project-off"),
          level: "batch",
          checkType: TOPIC_CLUSTERING_EVALUATOR_TYPE,
        },
        scheduleOf("monitor-judge", "project-off"),
      ],
      flagOn: new Set(),
      onSettled: async (isOn) => {
        settledFor.push(
          await isOn("project-off", "monitor-topics"),
          await isOn("project-off", "monitor-judge"),
        );
      },
    });

    const runs = await clock.findDueRuns({ nowMs: NOW });

    expect(runs).toEqual([
      {
        tenantId: "project-off",
        monitorId: "monitor-topics",
        dueEndMs: LATEST_END,
        occurredAt: NOW,
      },
    ]);
    expect(settledFor).toEqual([true, false]);
  });

  it("records the settled windows of each page it reads, after the stuck ones failed", async () => {
    const { clock, settled } = await clockOver({
      schedules: [
        scheduleOf("monitor-ran", "project-ran"),
        scheduleOf("monitor-new", "project-new"),
      ],
      flagOn: new Set(["project-ran", "project-new"]),
    });

    await clock.findDueRuns({ nowMs: NOW });

    expect(settled).toEqual([{ monitorIds: ["monitor-ran", "monitor-new"], nowMs: NOW }]);
  });
});
