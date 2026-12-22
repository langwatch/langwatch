/**
 * @vitest-environment node
 * A queued quiet end whose monitor left the micro-batch goes back to the thread path. ADR-271.
 * @see modules/evaluation/specs/online-evaluation-conversation-level.feature
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { buildMonitor } from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import { MemoryEvaluationMicrobatchQueueRepository } from "../../../../repositories/memory/memory.evaluation-microbatch-queue.repository.ts";
import { microbatchSlotOf, queuedTraceOf } from "../../../../rules/evaluation-microbatch.rules.ts";
import { EvaluationMicrobatchRunService } from "../evaluation-microbatch-run.service.ts";

const PROJECT = "project-hand-back";
const MONITOR = "monitor-conversation";

function command(input: {
  trace: string;
  stage: "arrival" | "ended";
  quiet: boolean;
}): ExecuteEvaluationCommandData {
  return {
    tenantId: PROJECT,
    traceId: input.trace,
    threadId: "conversation-1",
    evaluationId: `evaluation-${input.trace}`,
    evaluatorId: MONITOR,
    evaluatorType: "langevals/llm_boolean",
    occurredAt: 0,
    conversation: { stage: input.stage },
    ...(input.quiet ? { threadIdleTimeout: 300 } : {}),
  };
}

async function runWith(query: string | null) {
  const queue = MemoryEvaluationMicrobatchQueueRepository.create();
  for (const data of [
    command({ trace: "quiet", stage: "ended", quiet: true }),
    command({ trace: "marked", stage: "ended", quiet: false }),
    command({ trace: "arrival", stage: "arrival", quiet: true }),
  ]) {
    await queue.enqueue({
      projectId: PROJECT,
      monitorId: MONITOR,
      slot: microbatchSlotOf(data),
      entry: queuedTraceOf(data),
      now: 0,
      maxQueued: 100,
    });
  }
  const sent: ExecuteEvaluationCommandData[] = [];
  const monitor = buildMonitor({
    id: MONITOR,
    enabled: true,
    executionMode: "ON_MESSAGE",
    level: "thread",
    query,
    matchPlan: null,
  });
  const runner = EvaluationMicrobatchRunService.create({
    queue,
    flag: { isOnStrictly: async () => true },
    monitors: createApiFixture<MonitorApi>({ findById: async () => monitor }),
    analytics: createApiFixture<AnalyticsApi>({}),
    traces: createApiFixture<TraceApi>({}),
    dispatch: async (data) => {
      sent.push(data);
    },
    now: () => 1_000,
  });
  await runner.runProject({ projectId: PROJECT });
  const left = await queue.takeDue({
    projectId: PROJECT,
    monitorId: MONITOR,
    now: Number.MAX_SAFE_INTEGER,
    limit: 100,
  });
  return { sent, left };
}

describe("a queued quiet end whose monitor no longer runs on the micro-batch", () => {
  /** @scenario "A queued quiet end goes back to the thread path when its monitor left the micro-batch" */
  it("is sent back as a conversation end, and the rest of the queue is cleared", async () => {
    const { sent, left } = await runWith(null);

    expect(sent).toEqual([
      expect.objectContaining({
        traceId: "quiet",
        conversation: { stage: "ended" },
        microbatch: { variables: null },
      }),
    ]);
    expect(left).toEqual([]);
  });
});
