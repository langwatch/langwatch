/** @see modules/evaluation/specs/online-evaluation-batch-level.feature */
import type { EvaluationRunData } from "@langwatch/evaluation-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryEvaluationBatchWindowRepository } from "../../../../repositories/memory/memory.evaluation-batch-window.repository.ts";
import { MemoryEvaluationRunRepository } from "../../../../repositories/memory/memory.evaluation-run.repository.ts";
import { MemoryOnlineEvaluationResultsRepository } from "../../../../repositories/memory/memory.online-evaluation-results.repository.ts";
import { BATCH_STALE_REASON } from "../../../../rules/evaluation-batch.rules.ts";
import { EvaluationBatchResultsService } from "../evaluation-batch-results.service.ts";

const PROJECT = "project-batch";
const MONITOR = "monitor-batch";
const DAY_MS = 86_400_000;
const END = Date.parse("2026-12-18T00:00:00.000Z");

function harness(input: { flag?: boolean; nowMs?: number; query?: string } = {}) {
  const windows = MemoryEvaluationBatchWindowRepository.create();
  const runs = MemoryEvaluationRunRepository.create();
  const service = EvaluationBatchResultsService.create({
    windows,
    results: MemoryOnlineEvaluationResultsRepository.create({ runs }),
    monitors: createApiFixture<MonitorApi>({
      getById: async () => ({ id: MONITOR, query: input.query }) as never,
    }),
    readers: {
      protectionsOf: async () => ({
        canSeeCosts: true,
        canSeeCapturedInput: true,
        canSeeCapturedOutput: true,
      }),
    },
    editorFlag: { isOnStrictly: async () => input.flag ?? true },
    now: () => input.nowMs ?? END + 120_000,
  });
  /** A settled batch run as the fold writes it. */
  const settle = async (run: {
    evaluationId: string;
    traceId: string;
    conversationId?: string;
    status: "processed" | "skipped" | "error";
    reason?: string | null;
    updatedAt?: number;
    periodEndMs?: number;
  }) => {
    const periodEndMs = run.periodEndMs ?? END;
    const at = run.updatedAt ?? END + 60_000;
    await runs.upsert({ tenantId: PROJECT, data: runOf({ ...run, periodEndMs, at }) });
  };
  return { service, windows, settle };
}

function runOf(input: {
  evaluationId: string;
  traceId: string;
  conversationId?: string;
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
    conversationId: input.conversationId ?? null,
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

async function ran(
  windows: MemoryEvaluationBatchWindowRepository,
  {
    byConversation,
    ...input
  }: {
    endMs: number;
    status: "judged" | "capped";
    matched: number;
    sent: number;
    byConversation?: boolean;
  },
) {
  const key = { projectId: PROJECT, monitorId: MONITOR, periodEndMs: input.endMs };
  const started = { periodStartMs: input.endMs - DAY_MS, nowMs: input.endMs };
  await windows.claim({ ...key, ...started, byConversation });
  await windows.finish({ ...key, ...input, error: null, nowMs: input.endMs + 60_000 });
}

const list = (service: EvaluationBatchResultsService) =>
  service.listBatches({ projectId: PROJECT, monitorId: MONITOR, limit: 50 }, { id: "user_1" });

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
      reason: "daily_cap_reached",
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

  /** @scenario "A window's items stay traces when its evaluation moves to conversations" */
  it("counts each window by the unit it was recorded in, whatever the query reads now", async () => {
    const { service, windows, settle } = harness({ query: "SELECT TraceId FROM conversations" });
    const ends = [
      { endMs: END, byConversation: true },
      { endMs: END - DAY_MS, byConversation: false },
      { endMs: END - 2 * DAY_MS },
    ];
    for (const end of ends) {
      await ran(windows, { ...end, status: "judged", matched: 2, sent: 2 });
      for (const turn of ["1", "2"]) {
        await settle({
          evaluationId: `eval-${end.endMs}-${turn}`,
          traceId: `trace-${turn}`,
          conversationId: "conversation",
          status: "processed",
          periodEndMs: end.endMs,
        });
      }
    }

    const { batches } = await list(service);

    expect(batches.map((batch) => batch.judged)).toEqual([1, 2, 2]);
  });

  /** @scenario "A conversation and a trace with the same id count apart" */
  it("counts a trace without a conversation apart from a conversation with its id", async () => {
    const { service, windows, settle } = harness({ query: "SELECT TraceId FROM conversations" });
    await ran(windows, { endMs: END, byConversation: true, status: "judged", matched: 3, sent: 3 });
    const run = { status: "processed" } as const;
    await settle({ ...run, evaluationId: "eval-1", traceId: "turn-1", conversationId: "same-id" });
    await settle({ ...run, evaluationId: "eval-2", traceId: "same-id" });
    await settle({ ...run, evaluationId: "eval-3", traceId: "trace-3", conversationId: "" });

    const { batches } = await list(service);

    expect(batches[0]).toMatchObject({ judged: 3 });
  });

  /** @scenario "A window none of whose runs carries it reads no judged items" */
  it("reads no items for a window no run carries, keeping what it matched and sent", async () => {
    const { service, windows } = harness();
    await ran(windows, { endMs: END, status: "judged", matched: 9, sent: 7 });

    const { batches } = await list(service);

    expect(batches[0]).toMatchObject({
      status: "judged",
      matched: 9,
      sent: 7,
      judged: 0,
      capped: 0,
      skipped: 0,
      failed: 0,
    });
  });

  /** @scenario "A window whose runs passed their retention says its results are gone" */
  it("marks a window that sent items and has no run left 7 days after it finished", async () => {
    const { service, windows, settle } = harness({ nowMs: END + 60_000 + 7 * DAY_MS });
    await ran(windows, { endMs: END + 1, status: "judged", matched: 9, sent: 7 });
    await ran(windows, { endMs: END, status: "judged", matched: 9, sent: 7 });
    await ran(windows, { endMs: END - DAY_MS, status: "judged", matched: 0, sent: 0 });
    await ran(windows, { endMs: END - 2 * DAY_MS, status: "judged", matched: 1, sent: 1 });
    await settle({
      evaluationId: "eval-kept",
      traceId: "trace-1",
      status: "processed",
      periodEndMs: END - 2 * DAY_MS,
    });

    const { batches } = await list(service);

    expect(batches.map((batch) => batch.resultsGone)).toEqual([
      undefined,
      true,
      undefined,
      undefined,
    ]);
  });

  /** @scenario "A window still running after an hour is recorded as taking longer than an hour" */
  it("shows a crashed window as failed with its reason", async () => {
    const { service, windows } = harness();
    const key = { projectId: PROJECT, monitorId: MONITOR, periodEndMs: END };
    await windows.claim({ ...key, periodStartMs: END - DAY_MS, nowMs: END });
    await windows.failStale({
      monitorIds: [MONITOR],
      beforeMs: END + 1,
      error: BATCH_STALE_REASON,
      nowMs: END + DAY_MS,
    });

    const { batches } = await list(service);

    expect(batches[0]).toMatchObject({ status: "failed", error: BATCH_STALE_REASON });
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
