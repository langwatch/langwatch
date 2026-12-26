/** @see modules/evaluation/specs/online-evaluation-backfill.feature */
import { describe, expect, it } from "vitest";

import { MemoryEvaluationBackfillRepository } from "../../repositories/memory/memory.evaluation-backfill.repository.ts";
import { RunOnlineEvaluationBackfillCommand } from "../evaluation-backfill.commands.ts";
import { runBackfillTick } from "../evaluation-backfill.intent.ts";
import type { RunOnlineEvaluationBackfillCommandData } from "../evaluation-backfill.process.ts";

const NOW = Date.parse("2026-12-23T12:00:00.000Z");

async function runningBackfills(ids: readonly string[]) {
  const backfills = MemoryEvaluationBackfillRepository.create();
  for (const [index, id] of ids.entries()) {
    await backfills.create({
      id,
      projectId: `project-${id}`,
      monitorId: `monitor-${id}`,
      evaluatorVersion: 1,
      monitorRevisionMs: 0,
      fromMs: 0,
      toMs: NOW,
      expected: 1,
      limitUsd: 1,
      createdById: null,
      createdAtMs: NOW + index,
    });
  }
  return backfills;
}

describe("the backfill clock", () => {
  /** @scenario "The clock sends one run per running backfill" */
  it("sends one run per running backfill, keyed by the tick", async () => {
    const backfills = await runningBackfills(["a", "b", "done"]);
    await backfills.end({
      projectId: "project-done",
      id: "done",
      status: "done",
      reason: null,
      nowMs: NOW,
    });
    const sent: RunOnlineEvaluationBackfillCommandData[] = [];
    const tick = runBackfillTick({
      findRunning: () => backfills.findRunning({ limit: 10 }),
      sendRun: async (data) => void sent.push(data),
    });

    await tick({ scheduledFor: NOW });
    await tick({ scheduledFor: NOW });

    expect(sent.slice(0, 2)).toEqual([
      { tenantId: "project-a", backfillId: "a", tickAt: NOW, occurredAt: NOW },
      { tenantId: "project-b", backfillId: "b", tickAt: NOW, occurredAt: NOW },
    ]);
    // A tick that runs again names the same jobs, so the queue absorbs them.
    expect(
      new Set(sent.map((data) => RunOnlineEvaluationBackfillCommand.makeJobId(data))).size,
    ).toBe(2);
  });

  it("fails the tick when a send failed, so the outbox sends it again", async () => {
    const backfills = await runningBackfills(["a"]);
    const tick = runBackfillTick({
      findRunning: () => backfills.findRunning({ limit: 10 }),
      sendRun: () => Promise.reject(new Error("the queue is down")),
    });

    await expect(tick({ scheduledFor: NOW })).rejects.toThrow("1 of 1");
  });
});
