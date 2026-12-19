/** @see modules/evaluation/specs/online-evaluation-batch-level.feature */
import type { MonitorApi, MonitorBatchSchedule } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryEvaluationBatchWindowRepository } from "../../../../repositories/memory/memory.evaluation-batch-window.repository.ts";
import { EvaluationBatchClockService } from "../evaluation-batch-clock.service.ts";

const NOW = Date.parse("2026-12-18T15:00:00.000Z");
const LATEST_END = Date.parse("2026-12-18T00:00:00.000Z");
const DAILY = { cron: "0 0 * * *", timezone: "UTC" };

function scheduleOf(id: string, projectId: string): MonitorBatchSchedule {
  return { id, projectId, schedule: DAILY };
}

async function clockOver(input: { schedules: MonitorBatchSchedule[]; flagOn: Set<string> }) {
  const windows = MemoryEvaluationBatchWindowRepository.create();
  await windows.claim({
    projectId: "project-ran",
    monitorId: "monitor-ran",
    periodStartMs: LATEST_END - 86_400_000,
    periodEndMs: LATEST_END,
    nowMs: LATEST_END,
  });
  const flagReads: string[] = [];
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
  });
  return { clock, flagReads };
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
});
