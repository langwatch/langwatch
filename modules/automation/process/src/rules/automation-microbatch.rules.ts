/**
 * The trigger micro-batch's pure rules: what a queued trace or result keeps, which queued ids a
 * page pass matched, and what happens to the rest. A copy of ADR-246's runner on automation's own
 * queue (actions.md 6.4). Spec: modules/automation/specs/trigger-query-microbatch.feature.
 */
import {
  LangWatchQLAppFunctionKeyCapError,
  LangWatchQLAppFunctionReadBudgetError,
  LangWatchQLResultTooLargeError,
  type LangWatchQLSelection,
} from "@langwatch/analytics-contract";
import type { TriggerQuerySubject } from "@langwatch/automation-contract";
import { z } from "zod";

/** How often the global tick wakes. */
export const TRIGGER_MICROBATCH_TICK_MS = 60_000;
/** Ids one page pass reads. */
export const TRIGGER_MICROBATCH_PASS_SIZE = 1_000;
/** Passes per subject and run, so a burst drains without holding the project's lane. */
export const TRIGGER_MICROBATCH_PASSES_PER_RUN = 10;
/** Ticks a queued id is checked before it leaves the queue unmatched. */
export const TRIGGER_MICROBATCH_MAX_TICKS = 3;
/** Ids one subject of a project holds queued; past this an id is not queued. */
export const TRIGGER_MICROBATCH_MAX_QUEUED = 100_000;
/** How long a queue key lives past its last write. */
export const TRIGGER_MICROBATCH_QUEUE_TTL_MS = 24 * 60 * 60 * 1000;
/** How far before the earliest queued id a page pass's window opens. */
export const TRIGGER_MICROBATCH_WINDOW_LEAD_MS = 24 * 60 * 60 * 1000;
/** Projects one tick reads from the queued set. */
export const TRIGGER_MICROBATCH_PROJECTS_PER_TICK = 10_000;
/** Micro-batch triggers one project may hold (actions.md 6.10). */
export const TRIGGER_MICROBATCH_LIMIT = 10;

const TRACE_ID_COLUMN = "TraceId";
const EVALUATION_ID_COLUMN = "EvaluationId";

/** A queued trace or result: its ids, when it happened and the ticks it was checked. */
const queuedEntrySchemaDefinition = z.object({
  traceId: z.string().min(1),
  evaluationId: z.string().min(1).nullable(),
  occurredAt: z.number().int().nonnegative(),
  ticks: z.number().int().nonnegative(),
});
export type TriggerMicrobatchEntry = z.infer<typeof queuedEntrySchemaDefinition>;

/** A stored entry as read: the entry, or undefined for one this release cannot read. */
export function parseTriggerMicrobatchEntry(raw: string): TriggerMicrobatchEntry | undefined {
  try {
    const parsed = queuedEntrySchemaDefinition.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** The queue slot: a trace by its id, a result by its own id. */
export function triggerMicrobatchSlotOf({
  subject,
  entry,
}: {
  subject: TriggerQuerySubject;
  entry: Pick<TriggerMicrobatchEntry, "traceId" | "evaluationId">;
}): string {
  return subject === "evaluations" && entry.evaluationId !== null
    ? entry.evaluationId
    : entry.traceId;
}

/** The page pass finds its rows by `TraceId`, so the statement must output that column. */
export function selectsTraceId(
  selections: readonly Pick<LangWatchQLSelection, "text" | "alias">[],
): boolean {
  return selections.some((selection) =>
    selection.alias === null || selection.alias === undefined
      ? selection.text.trim() === TRACE_ID_COLUMN
      : selection.alias === TRACE_ID_COLUMN,
  );
}

/** Which queued slots a page matched, and which of them its rows show ClickHouse read. */
export type TriggerMicrobatchMatch = Readonly<{ matched: Set<string>; checked: Set<string> }>;

/**
 * The queued slots a page's rows matched. A row with an `EvaluationId` matches only that queued
 * result, never another result of its trace. A row without one matches its trace's slots, but
 * shows only a queued trace was read: a queued result of it may not be projected yet.
 */
export function matchedTriggerMicrobatchSlots({
  rows,
  queued,
}: {
  rows: readonly Readonly<Record<string, unknown>>[];
  queued: readonly Readonly<{ slot: string; entry: TriggerMicrobatchEntry }>[];
}): TriggerMicrobatchMatch {
  const byResult = new Map<string, string>();
  const byTrace = new Map<string, { slot: string; isTrace: boolean }[]>();
  for (const { slot, entry } of queued) {
    if (entry.evaluationId !== null) byResult.set(entry.evaluationId, slot);
    const slots = byTrace.get(entry.traceId) ?? [];
    byTrace.set(entry.traceId, [...slots, { slot, isTrace: entry.evaluationId === null }]);
  }
  const matched = new Set<string>();
  const checked = new Set<string>();
  for (const row of rows) {
    for (const { slot, isChecked } of slotsOfRow({ row, byResult, byTrace })) {
      matched.add(slot);
      if (isChecked) checked.add(slot);
    }
  }
  return { matched, checked };
}

/** The queued slots one result row matches, each with whether the row shows it was read. */
function slotsOfRow(input: {
  row: Readonly<Record<string, unknown>>;
  byResult: ReadonlyMap<string, string>;
  byTrace: ReadonlyMap<string, readonly { slot: string; isTrace: boolean }[]>;
}): { slot: string; isChecked: boolean }[] {
  const evaluationId = input.row[EVALUATION_ID_COLUMN];
  if (typeof evaluationId === "string") {
    const slot = input.byResult.get(evaluationId);
    return slot === undefined ? [] : [{ slot, isChecked: true }];
  }
  const traceId = input.row[TRACE_ID_COLUMN];
  if (typeof traceId !== "string") return [];
  return (input.byTrace.get(traceId) ?? []).map(({ slot, isTrace }) => ({
    slot,
    isChecked: isTrace,
  }));
}

/** What happens to a queued id no trigger matched this tick. */
export type TriggerMicrobatchFate = "leave" | "retry" | "expire";

/**
 * A projected trace no trigger matched leaves. A trace not projected yet, a pass that failed, or
 * an unmatched result (whose row may not be projected yet) waits for the next tick, up to three.
 */
export function triggerMicrobatchFate({
  subject,
  isProjected,
  hasFailed,
  ticks,
}: {
  subject: TriggerQuerySubject;
  isProjected: boolean;
  hasFailed: boolean;
  /** Ticks already counted against it, this one excluded. */
  ticks: number;
}): TriggerMicrobatchFate {
  if (!hasFailed && subject === "traces" && isProjected) return "leave";
  return ticks + 1 >= TRIGGER_MICROBATCH_MAX_TICKS ? "expire" : "retry";
}

export type TriggerMicrobatchPassSplit =
  | Readonly<{ kind: "split"; size: number }>
  | Readonly<{ kind: "none" }>;

/**
 * The smaller passes a refused or cut page is read again in: sized to the key cap it passed, half
 * for a read budget, result size or byte ceiling. None for one id or any other refusal.
 */
export function triggerMicrobatchPassSplit({
  size,
  error,
}: {
  size: number;
  /** Why the page fell short; absent when its rows were cut at the byte ceiling. */
  error?: unknown;
}): TriggerMicrobatchPassSplit {
  const halves = { kind: "split", size: Math.ceil(size / 2) } as const;
  if (size <= 1) return { kind: "none" };
  if (error instanceof LangWatchQLAppFunctionKeyCapError) {
    const cap = Number(error.meta.cap);
    const distinct = Number(error.meta.distinct);
    if (!(cap > 0 && distinct > cap)) return halves;
    const capped = Math.floor((size * cap) / distinct);
    return { kind: "split", size: Math.max(1, Math.min(size - 1, capped)) };
  }
  const isTooMuch =
    error instanceof LangWatchQLAppFunctionReadBudgetError ||
    error instanceof LangWatchQLResultTooLargeError;
  if (error === undefined || isTooMuch) return halves;
  return { kind: "none" };
}

/** The window a pass reads: a day before the earliest queued id. */
export function triggerMicrobatchWindowOf(entries: readonly TriggerMicrobatchEntry[]): {
  fromMs: number;
} {
  const earliest = Math.min(...entries.map((entry) => entry.occurredAt));
  return { fromMs: earliest - TRIGGER_MICROBATCH_WINDOW_LEAD_MS };
}

/** The run's job identity: the project and the tick, so a resent tick runs once. */
export function triggerMicrobatchRunDedupId(data: {
  tenantId: string;
  occurredAt: number;
}): string {
  return `trigger-microbatch:${data.tenantId}:${data.occurredAt}`;
}
