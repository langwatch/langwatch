import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type { MonitorMatchPlan, MonitorWithEvaluator } from "@langwatch/monitor-contract";

import { batchItemIsSystemCreated, type BatchWindow } from "./evaluation-batch.rules.ts";
import { matchedVariablesOf } from "./evaluation-microbatch.rules.ts";

/** One row a batch window read, with the conversation each trace of its page belongs to. */
export type BatchItemRow = Readonly<{
  window: BatchWindow;
  row: Readonly<Record<string, unknown>>;
  conversations: ReadonlyMap<string, string>;
}>;

/** The judge command for one row: its variables, its window and its evaluator as saved. ADR-261 §8. */
export function batchItemOf({
  monitor,
  plan,
  window,
  row,
  conversations,
  evaluationId,
  nowMs,
}: BatchItemRow &
  Readonly<{
    monitor: MonitorWithEvaluator;
    plan: MonitorMatchPlan;
    evaluationId: string;
    nowMs: number;
  }>): ExecuteEvaluationCommandData {
  const traceId = String(row.TraceId);
  const conversationId =
    typeof row.ConversationId === "string" ? row.ConversationId : conversations.get(traceId);
  return {
    tenantId: monitor.projectId,
    traceId,
    evaluationId,
    evaluatorId: monitor.id,
    evaluatorType: monitor.checkType,
    evaluatorName: monitor.evaluator?.name ?? monitor.name,
    isGuardrail: false,
    occurredAt: nowMs,
    ...(conversationId ? { threadId: conversationId } : {}),
    microbatch: {
      ...matchedVariablesOf({ row, plan }),
      evaluator: monitor.evaluator
        ? { id: monitor.evaluator.id, version: monitor.evaluator.version ?? null }
        : null,
      parameters: monitor.parameters,
    },
    batch: { periodStartMs: window.startMs, periodEndMs: window.endMs },
    ...(batchItemIsSystemCreated(monitor) ? { systemCreated: true } : {}),
  };
}
