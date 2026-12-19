/** @see modules/evaluation/specs/online-evaluation-batch-level.feature */
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { EvaluationBatchTallyRepository } from "../../../../repositories/evaluation-batch-tally.repository.ts";
import { MemoryEvaluationBatchTallyRepository } from "../../../../repositories/memory/memory.evaluation-batch-tally.repository.ts";
import { MemoryEvaluationBatchWindowRepository } from "../../../../repositories/memory/memory.evaluation-batch-window.repository.ts";
import { DAILY_CAP_SKIP } from "../../../../rules/evaluation-daily-cap.rules.ts";
import { EvaluationBatchResultsService } from "../evaluation-batch-results.service.ts";

const PROJECT = "project-batch";
const MONITOR = "monitor-batch";
const DAY_MS = 86_400_000;
const END = Date.parse("2026-12-18T00:00:00.000Z");

function harness(input: { flag?: boolean; nowMs?: number; refusedWrites?: number } = {}) {
  const windows = MemoryEvaluationBatchWindowRepository.create();
  const memory = MemoryEvaluationBatchTallyRepository.create();
  let refused = input.refusedWrites ?? 0;
  const tallies: EvaluationBatchTallyRepository = {
    increment: async (write) => {
      if (refused > 0) {
        refused -= 1;
        throw new Error("tally store unavailable");
      }
      await memory.increment(write);
    },
    findTallies: (query) => memory.findTallies(query),
  };
  const service = EvaluationBatchResultsService.create({
    windows,
    tallies,
    monitors: createApiFixture<MonitorApi>({ getById: async () => ({ id: MONITOR }) as never }),
    editorFlag: { isOnStrictly: async () => input.flag ?? true },
    now: () => input.nowMs ?? END + DAY_MS,
  });
  return { service, windows, tallies };
}

function itemOf(evaluationId: string, periodEndMs = END): ExecuteEvaluationCommandData {
  return {
    tenantId: PROJECT,
    evaluationId,
    batch: { periodStartMs: periodEndMs - DAY_MS, periodEndMs },
  } as ExecuteEvaluationCommandData;
}

async function ran(
  windows: MemoryEvaluationBatchWindowRepository,
  input: { endMs: number; status: "judged" | "capped"; matched: number; sent: number },
) {
  const key = { projectId: PROJECT, monitorId: MONITOR, periodEndMs: input.endMs };
  await windows.claim({ ...key, periodStartMs: input.endMs - DAY_MS, nowMs: input.endMs });
  await windows.finish({ ...key, ...input, error: null, nowMs: input.endMs + 60_000 });
}

describe("a batch evaluation's windows", () => {
  /** @scenario "Each judged, capped, skipped or failed batch item counts toward its window" */
  it("counts each item once as judged, capped, skipped or failed", async () => {
    const { service, tallies } = harness();
    const observe = (id: string, status: string, details: string | null) =>
      service.observe({ data: itemOf(id), monitorId: MONITOR, status, details });

    await observe("eval-1", "processed", null);
    await observe("eval-1", "processed", null);
    await observe("eval-2", "skipped", DAILY_CAP_SKIP.details);
    await observe("eval-3", "error", "judge failed");
    await observe("eval-4", "skipped", "No content to evaluate");

    await expect(
      tallies.findTallies({ projectId: PROJECT, monitorId: MONITOR, periodEndsMs: [END] }),
    ).resolves.toEqual([{ judged: 1, capped: 1, skipped: 1, failed: 1 }]);
  });

  /** @scenario "A batch item counted again counts once, as its latest outcome" */
  it("moves a replayed item's count to its latest outcome", async () => {
    const { service, tallies } = harness();

    await service.observe({
      data: itemOf("eval-1"),
      monitorId: MONITOR,
      status: "error",
      details: "x",
    });
    await service.observe({
      data: itemOf("eval-1"),
      monitorId: MONITOR,
      status: "processed",
      details: null,
    });

    await expect(
      tallies.findTallies({ projectId: PROJECT, monitorId: MONITOR, periodEndsMs: [END] }),
    ).resolves.toEqual([{ judged: 1, capped: 0, skipped: 0, failed: 0 }]);
  });

  /** @scenario "A tally write that fails is tried again without judging the item again" */
  it("tries a refused tally write again and counts the item once", async () => {
    const { service, tallies } = harness({ refusedWrites: 2 });

    await service.observe({
      data: itemOf("eval-1"),
      monitorId: MONITOR,
      status: "processed",
      details: null,
    });

    await expect(
      tallies.findTallies({ projectId: PROJECT, monitorId: MONITOR, periodEndsMs: [END] }),
    ).resolves.toEqual([{ judged: 1, capped: 0, skipped: 0, failed: 0 }]);
  });

  /** @scenario "A window whose tally expired reads its sent items as judged" */
  it("reads an old window with no tally as its sent judged, a recent one as 0", async () => {
    const old = END - 200 * DAY_MS;
    const { service, windows } = harness({ nowMs: END + DAY_MS });
    await ran(windows, { endMs: old, status: "judged", matched: 40, sent: 40 });
    await ran(windows, { endMs: END, status: "judged", matched: 9, sent: 9 });

    const { batches } = await service.listBatches({
      projectId: PROJECT,
      monitorId: MONITOR,
      limit: 50,
    });

    expect(batches.map((batch) => [batch.periodEnd, batch.judged])).toEqual([
      [END, 0],
      [old, 40],
    ]);
  });

  /** @scenario "The windows of a batch evaluation are listed newest first with their counts" */
  it("lists them newest first, the capped one with 120 judged of 312 matched", async () => {
    const { service, windows } = harness();
    await ran(windows, { endMs: END - 2 * DAY_MS, status: "judged", matched: 4, sent: 4 });
    await ran(windows, { endMs: END - DAY_MS, status: "judged", matched: 9, sent: 9 });
    await ran(windows, { endMs: END, status: "capped", matched: 312, sent: 120 });
    for (let index = 0; index < 120; index += 1) {
      await service.observe({
        data: itemOf(`eval-${index}`),
        monitorId: MONITOR,
        status: "processed",
        details: null,
      });
    }

    const { batches } = await service.listBatches({
      projectId: PROJECT,
      monitorId: MONITOR,
      limit: 50,
    });

    expect(batches.map((batch) => batch.periodEnd)).toEqual([END, END - DAY_MS, END - 2 * DAY_MS]);
    expect(batches[0]).toMatchObject({
      periodStart: END - DAY_MS,
      status: "capped",
      matched: 312,
      sent: 120,
      judged: 120,
    });
  });

  /** @scenario "Reading the batches needs the editor flag and evaluations:view" */
  it("refuses the read with the editor flag off", async () => {
    const { service } = harness({ flag: false });

    await expect(
      service.listBatches({ projectId: PROJECT, monitorId: MONITOR, limit: 50 }),
    ).rejects.toMatchObject({ code: "online_evaluations_editor_not_enabled" });
  });
});
