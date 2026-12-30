/** @see modules/evaluation/specs/online-evaluation-batch-level.feature */
import type {
  EvaluationBatchWindowSettledEventData,
  EvaluationRunData,
} from "@langwatch/evaluation-contract";
import type { Command } from "@langwatch/eventing";
import { describe, expect, it } from "vitest";

import { RecordBatchWindowSettledCommand } from "../../../../eventing/evaluation-lifecycle.commands.ts";
import { MemoryEvaluationBatchWindowRepository } from "../../../../repositories/memory/memory.evaluation-batch-window.repository.ts";
import { MemoryEvaluationRunRepository } from "../../../../repositories/memory/memory.evaluation-run.repository.ts";
import { MemoryOnlineEvaluationResultsRepository } from "../../../../repositories/memory/memory.online-evaluation-results.repository.ts";
import { BATCH_SETTLE_GRACE_MS } from "../../../../rules/evaluation-batch-settle.rules.ts";
import { BATCH_STALE_REASON } from "../../../../rules/evaluation-batch.rules.ts";
import { EvaluationBatchSettleService } from "../evaluation-batch-settle.service.ts";

const PROJECT = "project-batch";
const MONITOR = "monitor-batch";
const DAY_MS = 86_400_000;
const END = Date.parse("2026-12-18T00:00:00.000Z");
const FINISHED = END + 60_000;

type Fact = Omit<EvaluationBatchWindowSettledEventData, "tenantId">;

function harness({ flagOn = true }: { flagOn?: boolean } = {}) {
  const windows = MemoryEvaluationBatchWindowRepository.create();
  const runs = MemoryEvaluationRunRepository.create();
  const facts: Fact[] = [];
  const service = EvaluationBatchSettleService.create({
    windows,
    results: MemoryOnlineEvaluationResultsRepository.create({ runs }),
    lifecycle: {
      batchWindowSettled: async (fact) => {
        facts.push(fact);
      },
    },
  });
  const report = (nowMs: number) =>
    service.reportSettled({ monitorIds: [MONITOR], isOn: async () => flagOn, nowMs });
  const judged = async (run: { traceId: string; passed: boolean | null; score: number | null }) =>
    runs.upsert({ tenantId: PROJECT, data: runOf(run) });
  return { windows, facts, report, judged };
}

function runOf(input: {
  traceId: string;
  passed: boolean | null;
  score: number | null;
}): EvaluationRunData {
  return {
    evaluationId: `eval-${input.traceId}`,
    evaluatorId: MONITOR,
    evaluatorType: "langevals/llm_boolean",
    evaluatorName: null,
    traceId: input.traceId,
    isGuardrail: false,
    status: "processed",
    score: input.score,
    passed: input.passed,
    label: null,
    details: null,
    inputs: null,
    error: null,
    errorDetails: null,
    createdAt: FINISHED,
    updatedAt: FINISHED,
    LastEventOccurredAt: FINISHED,
    archivedAt: null,
    scheduledAt: FINISHED,
    startedAt: FINISHED,
    completedAt: FINISHED,
    costId: null,
    origin: "online",
    reason: null,
    batchPeriodEnd: END,
  };
}

async function finished(
  windows: MemoryEvaluationBatchWindowRepository,
  input: { status: "judged" | "failed"; sent: number; error?: string; finishedAtMs?: number },
) {
  const key = { projectId: PROJECT, monitorId: MONITOR, periodEndMs: END };
  await windows.claim({ ...key, periodStartMs: END - DAY_MS, nowMs: END });
  await windows.finish({
    ...key,
    status: input.status,
    matched: input.sent,
    sent: input.sent,
    error: input.error ?? null,
    nowMs: input.finishedAtMs ?? FINISHED,
  });
}

describe("a finished batch window's settled fact", () => {
  /** @scenario "A finished window is recorded as settled once every sent item has a result" */
  it("waits for every sent item, then records the counts once", async () => {
    const { windows, facts, report, judged } = harness();
    await finished(windows, { status: "judged", sent: 3 });
    await judged({ traceId: "trace-1", passed: true, score: 1 });
    await judged({ traceId: "trace-2", passed: false, score: 0 });

    await report(FINISHED + 60_000);
    expect(facts).toEqual([]);

    await judged({ traceId: "trace-3", passed: true, score: 0.5 });
    await report(FINISHED + 120_000);
    await report(FINISHED + 180_000);

    expect(facts).toEqual([
      expect.objectContaining({
        projectId: PROJECT,
        monitorId: MONITOR,
        periodStartMs: END - DAY_MS,
        periodEndMs: END,
        status: "judged",
        error: null,
        matched: 3,
        sent: 3,
        judged: 3,
        capped: 0,
        skipped: 0,
        failed: 0,
        passed: 2,
        withVerdict: 3,
        scored: 3,
        averageScore: 0.5,
      }),
    ]);
  });

  /** @scenario "A window whose items never all settle is recorded as settled 15 minutes after it finished" */
  it("records the counts it has once the grace passed", async () => {
    const { windows, facts, report, judged } = harness();
    await finished(windows, { status: "judged", sent: 3 });
    await judged({ traceId: "trace-1", passed: false, score: null });

    await report(FINISHED + BATCH_SETTLE_GRACE_MS - 1);
    expect(facts).toEqual([]);
    await report(FINISHED + BATCH_SETTLE_GRACE_MS);

    expect(facts).toEqual([
      expect.objectContaining({
        judged: 1,
        sent: 3,
        passed: 0,
        withVerdict: 1,
        averageScore: null,
      }),
    ]);
  });

  /** @scenario "A failed window is recorded as settled at once with its reason" */
  it("records a failed window that sent nothing at once", async () => {
    const { windows, facts, report } = harness();
    await finished(windows, { status: "failed", sent: 0, error: BATCH_STALE_REASON });

    await report(FINISHED);

    expect(facts).toEqual([
      expect.objectContaining({ status: "failed", error: BATCH_STALE_REASON, sent: 0, judged: 0 }),
    ]);
  });

  /** @scenario "Only recent windows of projects with the flag are recorded as settled" */
  it("leaves windows that finished over 2 hours ago, and projects with the flag off", async () => {
    const old = harness();
    await finished(old.windows, { status: "failed", sent: 0, finishedAtMs: FINISHED });
    await old.report(FINISHED + 2 * 60 * 60 * 1000 + 1);
    expect(old.facts).toEqual([]);

    const off = harness({ flagOn: false });
    await finished(off.windows, { status: "failed", sent: 0 });
    await off.report(FINISHED);
    expect(off.facts).toEqual([]);
  });

  /** @scenario "A settled fact recorded twice is one event" */
  it("keys the event by the evaluation and the window's end", () => {
    const data = {
      tenantId: PROJECT,
      occurredAt: FINISHED,
      projectId: PROJECT,
      monitorId: MONITOR,
      periodStartMs: END - DAY_MS,
      periodEndMs: END,
      status: "judged" as const,
      error: null,
      matched: 1,
      sent: 1,
      judged: 1,
      capped: 0,
      skipped: 0,
      failed: 0,
      passed: 1,
      withVerdict: 1,
      scored: 0,
      averageScore: null,
    };
    const handler = new RecordBatchWindowSettledCommand();
    const command = (occurredAt: number) =>
      ({ tenantId: PROJECT, data: { ...data, occurredAt } }) as Command<typeof data>;

    const [first] = handler.handle(command(FINISHED));
    const [again] = handler.handle(command(FINISHED + 60_000));

    const [next] = handler.handle({
      ...command(FINISHED),
      data: { ...data, periodEndMs: END + DAY_MS },
    });

    expect(first?.idempotencyKey).toBe(again?.idempotencyKey);
    expect(next?.idempotencyKey).not.toBe(first?.idempotencyKey);
  });
});
