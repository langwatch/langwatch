/** @see modules/evaluation/specs/online-evaluation-batch-level.feature */
import type {
  EvaluationRunData,
  ExecuteEvaluationCommandData,
} from "@langwatch/evaluation-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { EvaluationBatchTallyRepository } from "../../../../repositories/evaluation-batch-tally.repository.ts";
import { MemoryEvaluationBatchTallyRepository } from "../../../../repositories/memory/memory.evaluation-batch-tally.repository.ts";
import { MemoryEvaluationBatchWindowRepository } from "../../../../repositories/memory/memory.evaluation-batch-window.repository.ts";
import { MemoryEvaluationRunRepository } from "../../../../repositories/memory/memory.evaluation-run.repository.ts";
import { MemoryOnlineEvaluationResultsRepository } from "../../../../repositories/memory/memory.online-evaluation-results.repository.ts";
import { DAILY_CAP_SKIP } from "../../../../rules/evaluation-daily-cap.rules.ts";
import { EvaluationBatchResultsService } from "../evaluation-batch-results.service.ts";

const PROJECT = "project-batch";
const MONITOR = "monitor-batch";
const DAY_MS = 86_400_000;
const END = Date.parse("2026-12-18T00:00:00.000Z");

function harness(input: { flag?: boolean; nowMs?: number; refusedWrites?: number } = {}) {
  const windows = MemoryEvaluationBatchWindowRepository.create();
  const memory = MemoryEvaluationBatchTallyRepository.create();
  const runs = MemoryEvaluationRunRepository.create();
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
    results: MemoryOnlineEvaluationResultsRepository.create({ runs }),
    monitors: createApiFixture<MonitorApi>({ getById: async () => ({ id: MONITOR }) as never }),
    editorFlag: { isOnStrictly: async () => input.flag ?? true },
    now: () => input.nowMs ?? END + DAY_MS,
  });
  /** A settled batch run as the fold writes it, and its outcome counted toward the tally. */
  const settle = async (run: {
    evaluationId: string;
    traceId: string;
    status: "processed" | "skipped" | "error";
    reason?: string | null;
    updatedAt?: number;
    periodEndMs?: number;
  }) => {
    const periodEndMs = run.periodEndMs ?? END;
    const at = run.updatedAt ?? END + 60_000;
    await runs.upsert({ tenantId: PROJECT, data: runOf({ ...run, periodEndMs, at }) });
    await service.observe({
      data: itemOf(run.evaluationId, periodEndMs),
      monitorId: MONITOR,
      status: run.status,
      reason: run.reason ?? null,
    });
  };
  return { service, windows, tallies, runs, settle };
}

function runOf(input: {
  evaluationId: string;
  traceId: string;
  status: "processed" | "skipped" | "error";
  reason?: string | null;
  periodEndMs: number;
  at: number;
}): EvaluationRunData {
  return {
    evaluationId: input.evaluationId,
    evaluatorId: MONITOR,
    evaluatorType: "langevals/llm_boolean",
    evaluatorName: null,
    traceId: input.traceId,
    isGuardrail: false,
    status: input.status,
    score: null,
    passed: null,
    label: null,
    details: null,
    inputs: null,
    error: null,
    errorDetails: null,
    createdAt: input.at,
    updatedAt: input.at,
    LastEventOccurredAt: input.at,
    archivedAt: null,
    scheduledAt: input.at,
    startedAt: input.at,
    completedAt: input.at,
    costId: null,
    origin: "online",
    reason: input.reason ?? null,
    batchPeriodEnd: input.periodEndMs,
  };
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

const list = (service: EvaluationBatchResultsService) =>
  service.listBatches({ projectId: PROJECT, monitorId: MONITOR, limit: 50 });

describe("a batch evaluation's windows", () => {
  /** @scenario "Each judged, capped, skipped or failed batch item counts toward its window" */
  it("counts the window's runs as judged, capped, skipped or failed", async () => {
    const { service, windows, settle } = harness();
    await ran(windows, { endMs: END, status: "judged", matched: 4, sent: 4 });

    await settle({ evaluationId: "eval-1", traceId: "trace-1", status: "processed" });
    await settle({
      evaluationId: "eval-2",
      traceId: "trace-2",
      status: "skipped",
      reason: DAILY_CAP_SKIP.reason,
    });
    await settle({ evaluationId: "eval-3", traceId: "trace-3", status: "error" });
    await settle({ evaluationId: "eval-4", traceId: "trace-4", status: "skipped" });

    const { batches } = await list(service);
    expect(batches[0]).toMatchObject({ judged: 1, capped: 1, skipped: 1, failed: 1 });
  });

  /** @scenario "A batch item judged again counts once, as its latest outcome" */
  it("counts a trace sent again under a new evaluation id once, as its latest run", async () => {
    const { service, windows, settle } = harness();
    await ran(windows, { endMs: END, status: "judged", matched: 1, sent: 1 });

    await settle({ evaluationId: "eval-first", traceId: "trace-1", status: "error" });
    await settle({
      evaluationId: "eval-again",
      traceId: "trace-1",
      status: "processed",
      updatedAt: END + 120_000,
    });

    const { batches } = await list(service);
    expect(batches[0]).toMatchObject({ judged: 1, capped: 0, skipped: 0, failed: 0 });
  });

  /** @scenario "A lost tally write does not change a window's counts" */
  it("reads the counts from the runs when every tally write was refused", async () => {
    const { service, windows, tallies, settle } = harness({ refusedWrites: 100 });
    await ran(windows, { endMs: END, status: "judged", matched: 2, sent: 2 });

    await settle({ evaluationId: "eval-1", traceId: "trace-1", status: "processed" });
    await settle({ evaluationId: "eval-2", traceId: "trace-2", status: "processed" });

    await expect(
      tallies.findTallies({ projectId: PROJECT, monitorId: MONITOR, periodEndsMs: [END] }),
    ).resolves.toEqual([null]);
    const { batches } = await list(service);
    expect(batches[0]).toMatchObject({ judged: 2, failed: 0 });
  });

  /** @scenario "A batch item counted again counts once, as its latest outcome" */
  it("moves a replayed item's tally count to its latest outcome", async () => {
    const { service, tallies } = harness();
    const observe = (status: string) =>
      service.observe({ data: itemOf("eval-1"), monitorId: MONITOR, status, reason: null });

    await observe("error");
    await observe("processed");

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
      reason: null,
    });

    await expect(
      tallies.findTallies({ projectId: PROJECT, monitorId: MONITOR, periodEndsMs: [END] }),
    ).resolves.toEqual([{ judged: 1, capped: 0, skipped: 0, failed: 0 }]);
  });

  /** @scenario "A window whose runs carry no window reads its tally, then its sent items" */
  it("reads the tally for a window no run recorded, then sent once that expired", async () => {
    const old = END - 200 * DAY_MS;
    const earlier = END - DAY_MS;
    const { service, windows } = harness({ nowMs: END + DAY_MS });
    await ran(windows, { endMs: old, status: "judged", matched: 40, sent: 40 });
    await ran(windows, { endMs: earlier, status: "judged", matched: 3, sent: 3 });
    await ran(windows, { endMs: END, status: "judged", matched: 9, sent: 9 });
    await service.observe({
      data: itemOf("eval-legacy", earlier),
      monitorId: MONITOR,
      status: "processed",
      reason: null,
    });

    const { batches } = await list(service);

    expect(batches.map((batch) => [batch.periodEnd, batch.judged])).toEqual([
      [END, 0],
      [earlier, 1],
      [old, 40],
    ]);
  });

  /** @scenario "The windows of a batch evaluation are listed newest first with their counts" */
  it("lists them newest first, the capped one with 120 judged of 312 matched", async () => {
    const { service, windows, settle } = harness();
    await ran(windows, { endMs: END - 2 * DAY_MS, status: "judged", matched: 4, sent: 4 });
    await ran(windows, { endMs: END - DAY_MS, status: "judged", matched: 9, sent: 9 });
    await ran(windows, { endMs: END, status: "capped", matched: 312, sent: 120 });
    for (let index = 0; index < 120; index += 1) {
      await settle({
        evaluationId: `eval-${index}`,
        traceId: `trace-${index}`,
        status: "processed",
      });
    }

    const { batches } = await list(service);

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

    await expect(list(service)).rejects.toMatchObject({
      code: "online_evaluations_editor_not_enabled",
    });
  });
});
