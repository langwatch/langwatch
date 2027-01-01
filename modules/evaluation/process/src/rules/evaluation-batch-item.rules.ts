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

/** The row's conversation, or its trace's when the row names none; empty without either. */
export function batchConversationOf({
  row,
  conversations,
}: Pick<BatchItemRow, "row" | "conversations">): string {
  const named = typeof row.ConversationId === "string" ? row.ConversationId : "";
  return named || (conversations.get(String(row.TraceId)) ?? "");
}

/** A window's unit: traces when an older release recorded it, whatever its evaluation reads now. */
export function batchCountsConversations(window: { byConversation: boolean | null }): boolean {
  return window.byConversation === true;
}

/** Windows of one evaluation in a row that count conversations: the first one's end, the last's. */
export type BatchConversationSpan = Readonly<{
  monitorId: string;
  firstEndMs: number;
  lastEndMs: number;
}>;

/**
 * The windows that count conversations as spans, from windows given by evaluation, oldest first. A
 * span ends only where a query was edited, so a year of hourly windows stays one short parameter.
 */
export function batchConversationSpansOf(
  windows: readonly Readonly<{
    monitorId: string;
    periodEndMs: number;
    byConversation: boolean | null;
  }>[],
): BatchConversationSpan[] {
  const spans: BatchConversationSpan[] = [];
  let open: BatchConversationSpan | undefined;
  for (const window of windows) {
    const { monitorId, periodEndMs } = window;
    if (!batchCountsConversations(window)) {
      open = undefined;
      continue;
    }
    if (open?.monitorId === monitorId) spans.pop();
    const firstEndMs = open?.monitorId === monitorId ? open.firstEndMs : periodEndMs;
    open = { monitorId, firstEndMs, lastEndMs: periodEndMs };
    spans.push(open);
  }
  return spans;
}

/** The spans as a results read takes them, so an item judged again in a window counts once. */
export function batchItemsFieldOf(windows: Parameters<typeof batchConversationSpansOf>[0]): {
  batchItems?: { conversationSpans: BatchConversationSpan[] };
} {
  if (windows.length === 0) return {};
  return { batchItems: { conversationSpans: batchConversationSpansOf(windows) } };
}

/** Whether the evaluation's window that ends then lies in one of the spans. */
export function isInBatchConversationSpan({
  spans,
  monitorId,
  periodEndMs,
}: {
  spans: readonly BatchConversationSpan[];
  monitorId: string;
  periodEndMs: number;
}): boolean {
  return spans.some(
    (span) =>
      span.monitorId === monitorId &&
      periodEndMs >= span.firstEndMs &&
      periodEndMs <= span.lastEndMs,
  );
}

/**
 * What a run or a row counts as in its window, as the ClickHouse counts name it: a conversation
 * where the window counts them, else the trace. The kind is kept apart, as their ids may be equal.
 */
export function batchItemKeyOf({
  traceId,
  conversationId,
  byConversation,
}: {
  traceId: string;
  conversationId: string | null | undefined;
  byConversation: boolean;
}): string {
  return byConversation && conversationId ? `conversation:${conversationId}` : `trace:${traceId}`;
}

/** The judge command for one row, with its window and its evaluator as saved. ADR-261 §8. */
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
  const conversationId = batchConversationOf({ row, conversations });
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
