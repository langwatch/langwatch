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
  /** A pass of another trigger read it on an earlier tick, so every pass now reads it too. */
  seen: z.literal(true).optional(),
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

type SelectionName = Pick<LangWatchQLSelection, "text" | "alias">;

function selectsColumn(selections: readonly SelectionName[], column: string): boolean {
  return selections.some((selection) =>
    selection.alias === null || selection.alias === undefined
      ? selection.text.trim() === column
      : selection.alias === column,
  );
}

/** The page pass finds its rows by `TraceId`, so the statement must output that column. */
export function selectsTraceId(selections: readonly SelectionName[]): boolean {
  return selectsColumn(selections, TRACE_ID_COLUMN);
}

const OWN_TRACE_ID =
  /^(?:(?:\w+\.)?TraceId|(?:[Aa][Nn][Yy]|anyLast|[Mm][Ii][Nn]|[Mm][Aa][Xx])\(\s*(?:\w+\.)?TraceId\s*\)|arg(?:Min|Max)\(\s*(?:\w+\.)?TraceId\s*,[^()]*\))$/;
/** The alias a statement writes behind an expression, which a selection's text keeps. */
const WRITTEN_ALIAS = /\s+(?:as\s+)?TraceId$/i;

/** Whether every `TraceId` the statement outputs is the row's own id, not a column named so. */
export function selectsOwnTraceId(selections: readonly SelectionName[]): boolean {
  const named = selections
    .map(({ text, alias }) => ({ written: text.replaceAll(/["`]/g, "").trim(), alias }))
    .filter(({ written, alias }) => (alias || written) === TRACE_ID_COLUMN);
  return (
    named.length > 0 &&
    named.every(({ written }) => OWN_TRACE_ID.test(written.replace(WRITTEN_ALIAS, "")))
  );
}

/** Opens with SELECT, past comments and brackets: a WITH can give any name another meaning. */
const OPENS_WITH_SELECT = /^(?:\s|\(|--[^\n]*\n|\/\*(?:[^*]|\*(?!\/))*\*\/)*SELECT\b/i;

/** Whether a WITH, or an alias inside an expression, can make `TraceId` another value. */
export function rebindsTraceId({
  sql,
  selections,
}: {
  sql: string;
  selections: readonly SelectionName[];
}): boolean {
  const plain = (text: string) => text.replaceAll(/["`]/g, "").trim();
  const named = plain(sql).match(/\bas\s+TraceId\b/gi)?.length ?? 0;
  const outputs = selections.filter(({ text }) => /\bas\s+TraceId$/i.test(plain(text)));
  return !OPENS_WITH_SELECT.test(sql) || named > outputs.length;
}

/** A result is matched by its own id, so a statement over evaluations outputs `EvaluationId`. */
export function selectsEvaluationId(selections: readonly SelectionName[]): boolean {
  return selectsColumn(selections, EVALUATION_ID_COLUMN);
}

/**
 * The queued slots a page's rows matched: a result by its own `EvaluationId`, a trace by a row of
 * its `TraceId` naming no queued result. A row with no `EvaluationId` column (a statement saved
 * before it had to select one) matches every queued result of its trace.
 */
export function matchedTriggerMicrobatchSlots({
  rows,
  queued,
}: {
  rows: readonly Readonly<Record<string, unknown>>[];
  queued: readonly Readonly<{ slot: string; entry: TriggerMicrobatchEntry }>[];
}): Set<string> {
  const byResult = new Map<string, string>();
  const byTrace = new Map<string, string[]>();
  const resultsByTrace = new Map<string, string[]>();
  for (const { slot, entry } of queued) {
    const own = entry.evaluationId === null ? byTrace : resultsByTrace;
    own.set(entry.traceId, [...(own.get(entry.traceId) ?? []), slot]);
    if (entry.evaluationId !== null) byResult.set(entry.evaluationId, slot);
  }
  const matched = new Set<string>();
  for (const row of rows) {
    for (const slot of slotsOfRow({ row, byResult, byTrace, resultsByTrace })) matched.add(slot);
  }
  return matched;
}

function slotsOfRow(input: {
  row: Readonly<Record<string, unknown>>;
  byResult: ReadonlyMap<string, string>;
  byTrace: ReadonlyMap<string, readonly string[]>;
  resultsByTrace: ReadonlyMap<string, readonly string[]>;
}): readonly string[] {
  const evaluationId = input.row[EVALUATION_ID_COLUMN];
  const result = typeof evaluationId === "string" ? input.byResult.get(evaluationId) : undefined;
  if (result !== undefined) return [result];
  const traceId = input.row[TRACE_ID_COLUMN];
  if (typeof traceId !== "string") return [];
  const traces = input.byTrace.get(traceId) ?? [];
  if (EVALUATION_ID_COLUMN in input.row) return traces;
  return [...traces, ...(input.resultsByTrace.get(traceId) ?? [])];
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

/** A queued id as a run reads it: its slot and the entry kept there. */
export type QueuedTriggerMatch = Readonly<{ slot: string; entry: TriggerMicrobatchEntry }>;

type PassesOverBatch = Readonly<{
  subject: TriggerQuerySubject;
  batch: readonly QueuedTriggerMatch[];
  /** The slots each trigger's passes matched. */
  reads: readonly ReadonlySet<string>[];
  failed: ReadonlySet<string>;
  /** Slots a trigger could not be asked about, since its privacy policy could not be read. */
  unasked: ReadonlySet<string>;
  projected: ReadonlySet<string>;
}>;

/**
 * Each queued id's fate. A trace projected before the passes was read by every pass; a result was
 * when every pass matched it or it was seen a tick earlier. Matched by only some passes, it is
 * read once more. One a trigger could not be asked about waits with no tick counted.
 */
export function triggerMicrobatchFatesOf(input: PassesOverBatch): {
  leaving: string[];
  retried: QueuedTriggerMatch[];
  expired: number;
} {
  const leaving: string[] = [];
  const retried: QueuedTriggerMatch[] = [];
  let expired = 0;
  for (const queued of input.batch) {
    if (input.unasked.has(queued.slot)) {
      retried.push(queued);
      continue;
    }
    const fate = fateOf({ ...input, queued });
    if (fate === "leave" || fate === "expire") {
      leaving.push(queued.slot);
      if (fate === "expire") expired++;
      continue;
    }
    const ticks = queued.entry.ticks + 1;
    const seen = fate === "seen" ? { seen: true as const } : {};
    retried.push({ ...queued, entry: { ...queued.entry, ticks, ...seen } });
  }
  return { leaving, retried, expired };
}

function fateOf(
  input: PassesOverBatch & Readonly<{ queued: QueuedTriggerMatch }>,
): TriggerMicrobatchFate | "seen" {
  const { queued, subject } = input;
  const hasFailed = input.failed.has(queued.slot);
  const readBy = input.reads.filter((read) => read.has(queued.slot)).length;
  const isProjected = input.projected.has(queued.entry.traceId);
  const isRead =
    subject === "traces"
      ? isProjected
      : readBy === input.reads.length || queued.entry.seen === true;
  if (!hasFailed && isRead) return "leave";
  if (!hasFailed && readBy > 0) return "seen";
  return triggerMicrobatchFate({ subject, isProjected, hasFailed, ticks: queued.entry.ticks });
}

/**
 * When an id kept for the next tick is due: by that tick, however late this run started, and after
 * this run's own reads, so its later batches skip it.
 */
export function triggerMicrobatchRetryAt({
  tickAt,
  startedAt,
}: {
  tickAt: number;
  startedAt: number;
}): number {
  return Math.max(tickAt + TRIGGER_MICROBATCH_TICK_MS / 2, startedAt + 1);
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
