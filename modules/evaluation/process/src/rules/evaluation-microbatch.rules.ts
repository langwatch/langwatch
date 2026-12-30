/**
 * The one-minute micro-batch's pure rules: what a queued trace keeps, which traces a pass judges,
 * keeps or lets go, and what a matched trace carries. ADR-246.
 */
import {
  LangWatchQLAppFunctionKeyCapError,
  LangWatchQLAppFunctionReadBudgetError,
  LangWatchQLResultTooLargeError,
} from "@langwatch/analytics-contract";
import {
  executeEvaluationCommandDataSchema,
  type ExecuteEvaluationCommandData,
} from "@langwatch/evaluation-contract";
import {
  MONITOR_MATCH_PLAN_VERSION,
  type MonitorMatchPlan,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import { LATE_TRACE_LIMIT_MS } from "@langwatch/trace-contract";
import { z } from "zod";

import { conversationEndSlotOf } from "./evaluation-conversation.rules.ts";
import { runsQueryEngine } from "./evaluation-deterministic.rules.ts";
import { draftVariablesOf } from "./evaluation-draft-test.rules.ts";

/** How often the global tick wakes. */
export const MICROBATCH_TICK_MS = 60_000;
/** Trace ids one page pass reads. */
export const MICROBATCH_PASS_SIZE = 1_000;
/** Passes one monitor runs per tick, so a burst drains without holding the project's lane. */
export const MICROBATCH_PASSES_PER_RUN = 10;
/** Ticks a trace is checked before it leaves the queue unjudged. */
export const MICROBATCH_MAX_TICKS = 3;
/** Ticks a dependent run waits for its upstream result to be readable before it leaves unjudged. */
export const MICROBATCH_UPSTREAM_MAX_WAITS = 60;
/** Traces one monitor holds queued; past this a trace is not queued. */
export const MICROBATCH_MAX_QUEUED = 100_000;
/** How long a queue key lives past its last write. */
export const MICROBATCH_QUEUE_TTL_MS = 24 * 60 * 60 * 1000;

/** How long a dependent run's slot is remembered after it queued, so a retried result skips it. */
export const DEPENDENT_SLOT_MEMORY_MS = 24 * 60 * 60 * 1000;
/** The most bytes of selected variables one command carries. */
export const MICROBATCH_VARIABLES_MAX_BYTES = 256 * 1024;
/** Projects one tick reads from the queued set. */
export const MICROBATCH_PROJECTS_PER_TICK = 10_000;

/** Why a micro-batch run judged nothing, as the skipped run records it. */
export const MICROBATCH_SKIP = {
  moved: "The online evaluation no longer runs in the one-minute micro-batch",
  oversized:
    "The variables the online evaluation's query selected for this trace are too large to judge",
  turnedOff: "The online evaluation was turned off after the trace matched",
  evaluatorChanged:
    "The online evaluation runs another evaluator than the one the trace matched with",
  revisionGone: "The evaluator version the trace matched with can no longer be read",
} as const;

const TRACE_ID_COLUMN = "TraceId";

/** A queued trace: the arriving command without its captured text, and the ticks it was checked. */
const queuedTraceSchemaDefinition = z.object({
  data: executeEvaluationCommandDataSchema,
  ticks: z.number().int().nonnegative(),
  /** Ticks a dependent run spent waiting for its upstream result to be readable. */
  waits: z.number().int().nonnegative().optional(),
});
export type MicrobatchQueuedTrace = z.infer<typeof queuedTraceSchemaDefinition>;

/** A stored entry as read: the queued trace, or one this release cannot read. */
export type MicrobatchStoredEntry =
  | Readonly<{ kind: "read"; entry: MicrobatchQueuedTrace }>
  | Readonly<{ kind: "unreadable" }>;

export function parseQueuedTrace(raw: string): MicrobatchStoredEntry {
  try {
    const parsed = queuedTraceSchemaDefinition.safeParse(JSON.parse(raw));
    return parsed.success ? { kind: "read", entry: parsed.data } : { kind: "unreadable" };
  } catch {
    return { kind: "unreadable" };
  }
}

/** Whether stored preconditions read the trace's input or output, which the queue leaves out. */
export function preconditionsReadContent(preconditions: unknown): boolean {
  if (!Array.isArray(preconditions)) return false;
  return preconditions.some((condition: unknown) => {
    if (condition === null || typeof condition !== "object") return false;
    const { field } = condition as Record<string, unknown>;
    return field === "input" || field === "output";
  });
}

/** What the queue keeps of an arriving run: no captured input or output, no attempt. */
export function queuedTraceOf(data: ExecuteEvaluationCommandData): MicrobatchQueuedTrace {
  const {
    computedInput: _input,
    computedOutput: _output,
    attempt: _attempt,
    microbatch: _microbatch,
    ...kept
  } = data;
  return { data: kept, ticks: 0 };
}

/**
 * The queue slot of an arriving run: its trace, or for a dependent run its trace and run, so two
 * results on one trace each queue their dependent run (ADR-254).
 */
export function microbatchSlotOf(
  data: Pick<
    ExecuteEvaluationCommandData,
    "traceId" | "evaluationId" | "dependency" | "conversation"
  >,
): string {
  if (data.conversation?.stage === "ended") return conversationEndSlotOf(data.traceId);
  return data.dependency ? `${data.traceId}/${data.evaluationId}` : data.traceId;
}

/**
 * Whether a monitor's stored plan runs on the micro-batch at trace level: a micro-batch plan, or
 * any plan whose evaluator reads its result from the query (ADR-247).
 */
export function runsOnMicrobatch(
  monitor: Pick<MonitorWithEvaluator, "query" | "matchPlan" | "level"> &
    Partial<Pick<MonitorWithEvaluator, "evaluator">>,
): monitor is Pick<MonitorWithEvaluator, "level"> & { query: string; matchPlan: MonitorMatchPlan } {
  return (
    !!monitor.query &&
    !!monitor.matchPlan &&
    monitor.level === "trace" &&
    (monitor.matchPlan.mode === "microbatch" || runsQueryEngine(monitor)) &&
    monitor.matchPlan.version === MONITOR_MATCH_PLAN_VERSION
  );
}

/** The trace ids rows came back for, each row first seen per trace. */
export function matchedRowsByTrace(
  rows: readonly Readonly<Record<string, unknown>>[],
): Map<string, Readonly<Record<string, unknown>>> {
  const byTrace = new Map<string, Readonly<Record<string, unknown>>>();
  for (const row of rows) {
    const traceId = row[TRACE_ID_COLUMN];
    if (typeof traceId !== "string" || traceId === "") continue;
    if (!byTrace.has(traceId)) byTrace.set(traceId, row);
  }
  return byTrace;
}

/** What a matched trace's command carries: its variables, none when too large, null when none. */
export function matchedVariablesOf({
  row,
  plan,
}: {
  row: Readonly<Record<string, unknown>>;
  plan: MonitorMatchPlan;
}): NonNullable<ExecuteEvaluationCommandData["microbatch"]> {
  if (plan.variables.length === 0) return { variables: null };
  // A value the row lacks is carried as null: the names carried are the names the run can read.
  const variables = Object.fromEntries(
    Object.entries(draftVariablesOf({ row, plan })).map(([name, value]) => [name, value ?? null]),
  );
  const bytes = new TextEncoder().encode(JSON.stringify(variables)).byteLength;
  return bytes > MICROBATCH_VARIABLES_MAX_BYTES
    ? { variables: null, isOversized: true }
    : { variables };
}

/**
 * What happens to a trace no row came back for: it leaves, retries with a tick counted, or, for a
 * dependent run whose upstream result is not readable yet, waits with no tick counted.
 */
export type UnmatchedFate = "leave" | "retry" | "wait" | "expire";

export function unmatchedFate({
  isProjected,
  readsOtherEvaluation,
  ticks,
  upstreamPending = false,
  waits = 0,
}: {
  isProjected: boolean;
  readsOtherEvaluation: boolean;
  /** Ticks already counted against it, this one excluded. */
  ticks: number;
  /** A dependent run whose upstream result the evaluations view does not show yet. */
  upstreamPending?: boolean;
  /** Ticks it already waited for that result, this one excluded. */
  waits?: number;
}): UnmatchedFate {
  if (isProjected && !readsOtherEvaluation) return "leave";
  if (readsOtherEvaluation && upstreamPending) {
    return waits + 1 >= MICROBATCH_UPSTREAM_MAX_WAITS ? "expire" : "wait";
  }
  return ticks + 1 >= MICROBATCH_MAX_TICKS ? "expire" : "retry";
}

/** The finished upstream results of these monitors, as the evaluations view has them. */
export function upstreamResultsStatement(monitorIds: readonly string[]): string {
  const ids = monitorIds.map((id) => `'${id.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`);
  return (
    `SELECT TraceId, EvaluationId FROM evaluations WHERE EvaluatorId IN (${ids.join(", ")}) ` +
    "AND Status IN ('processed', 'skipped', 'error')"
  );
}

/** How a refused or cut page is read again: in smaller passes, or not at all. */
export type MicrobatchPassSplit =
  | Readonly<{ kind: "split"; size: number }>
  | Readonly<{ kind: "none" }>;

/**
 * The smaller passes a refused or cut page is read again in: sized to the key cap it passed, half
 * for a read budget, result size or byte ceiling. None for one trace or any other refusal.
 */
export function microbatchPassSplit({
  traces,
  error,
}: {
  traces: number;
  /** Why the page fell short; absent when its rows were cut at the byte ceiling. */
  error?: unknown;
}): MicrobatchPassSplit {
  const halves = { kind: "split", size: Math.ceil(traces / 2) } as const;
  if (traces <= 1) return { kind: "none" };
  if (error instanceof LangWatchQLAppFunctionKeyCapError) {
    const cap = Number(error.meta.cap);
    const distinct = Number(error.meta.distinct);
    if (!(cap > 0 && distinct > cap)) return halves;
    const size = Math.floor((traces * cap) / distinct);
    return { kind: "split", size: Math.max(1, Math.min(traces - 1, size)) };
  }
  const isTooMuch =
    error instanceof LangWatchQLAppFunctionReadBudgetError ||
    error instanceof LangWatchQLResultTooLargeError;
  if (error === undefined || isTooMuch) return halves;
  return { kind: "none" };
}

/** The entry kept for the next tick: a wait counts a wait, a retry counts a tick. */
export function nextEntryOf({
  entry,
  fate,
}: {
  entry: MicrobatchQueuedTrace;
  fate: "retry" | "wait";
}): MicrobatchQueuedTrace {
  return fate === "wait"
    ? { ...entry, waits: (entry.waits ?? 0) + 1 }
    : { ...entry, ticks: entry.ticks + 1 };
}

/**
 * When a kept trace is due again: by the next tick, and after the run's own start, so its later
 * passes skip it. A run a tick or more late has the runs behind it follow within seconds, so its
 * traces wait one tick from its start.
 */
export function microbatchRetryAt({
  tickAt,
  startedAt,
}: {
  tickAt: number;
  startedAt: number;
}): number {
  if (startedAt - tickAt >= MICROBATCH_TICK_MS) return startedAt + MICROBATCH_TICK_MS;
  return Math.max(tickAt + MICROBATCH_TICK_MS / 2, startedAt + 1);
}

/** The window a pass reads: from the latest a trace may arrive before the earliest queued one. */
export function microbatchWindowOf(
  traces: readonly Readonly<{ data: Pick<ExecuteEvaluationCommandData, "occurredAt"> }>[],
): { fromMs: number } {
  const earliest = Math.min(...traces.map((trace) => trace.data.occurredAt));
  return { fromMs: earliest - LATE_TRACE_LIMIT_MS };
}

/** The micro-batch run's job identity: the project and the tick, so a resent tick runs once. */
export function microbatchRunDedupId(data: { tenantId: string; occurredAt: number }): string {
  return `microbatch:${data.tenantId}:${data.occurredAt}`;
}

/**
 * A matched slot's job identity, apart from the arriving run's own: a run after another
 * evaluation keys on its slot, so a second upstream result on the trace is its own job.
 */
export function microbatchMatchJobId(
  data: Pick<
    ExecuteEvaluationCommandData,
    "tenantId" | "traceId" | "evaluationId" | "evaluatorId" | "dependency" | "conversation"
  >,
): string {
  return `exec:${data.tenantId}:microbatch:${microbatchSlotOf(data)}:${data.evaluatorId}`;
}

/** The evaluator and version a match was read at, as the matched command carries it. */
export type MicrobatchMatchedEvaluator = NonNullable<
  NonNullable<ExecuteEvaluationCommandData["microbatch"]>["evaluator"]
>;

/** Which revision judges a match: the monitor as read, the version it matched at, or none. */
export type MicrobatchRevision =
  | Readonly<{ kind: "current" }>
  | Readonly<{ kind: "pinned"; evaluatorId: string; version: number }>
  | Readonly<{ kind: "gone"; reason: string }>;

/**
 * A match is judged by the evaluator version it was matched at, never one saved since (ADR-246
 * decision 8). A match that names none was queued before matches did, and judges the current one.
 */
export function microbatchRevisionOf({
  matched,
  monitor,
}: {
  matched: MicrobatchMatchedEvaluator | null | undefined;
  monitor: Pick<MonitorWithEvaluator, "enabled" | "evaluator">;
}): MicrobatchRevision {
  if (!monitor.enabled) return { kind: "gone", reason: MICROBATCH_SKIP.turnedOff };
  if (matched === undefined) return { kind: "current" };
  const current = monitor.evaluator ?? null;
  if ((matched?.id ?? null) !== (current?.id ?? null)) {
    return { kind: "gone", reason: MICROBATCH_SKIP.evaluatorChanged };
  }
  if (!matched || matched.version === null || matched.version === current?.version) {
    return { kind: "current" };
  }
  return { kind: "pinned", evaluatorId: matched.id, version: matched.version };
}
