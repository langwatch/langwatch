/**
 * A backfill's pure rules: its pace and limits, which evaluations it runs, how it walks the stored
 * traces, how a sample becomes a count, and what a sent trace carries. ADR-277.
 * @see modules/evaluation/specs/online-evaluation-backfill.feature
 */
import { createHash } from "node:crypto";

import {
  EVALUATION_PII_MODEL_MISSING_SKIP_REASON,
  EVALUATION_PII_PLAN_REQUIRED_SKIP_REASON,
  EVALUATION_SPEND_SKIP_REASONS,
  type EvaluationResultColumns,
  type ExecuteEvaluationCommandData,
  ONLINE_EVALUATION_BACKFILL_MAX_JUDGED,
  type OnlineEvaluationBackfillPrecision,
  type OnlineEvaluationBackfillRefusal,
  type OnlineEvaluationBackfillStopReason,
} from "@langwatch/evaluation-contract";
import {
  MONITOR_MATCH_PLAN_VERSION,
  monitorRunsAfterOf,
  readsConversationsView,
  runsAtConversationLevel,
  type MonitorMatchPlan,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import type { TraceCandidate } from "@langwatch/trace-contract";

import type {
  BackfillCursor,
  BackfillRecord,
} from "../repositories/evaluation-backfill.repository.ts";
import { runsOnMicrobatch } from "./evaluation-microbatch.rules.ts";
import { arrivingTracePlan } from "./evaluation-query-match.rules.ts";
import { isEvaluationSampled } from "./evaluation-sampling.rules.ts";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** Stored traces one page lists and checks. */
export const BACKFILL_PAGE_SIZE = 500;
export const BACKFILL_PAGES_PER_RUN = 10;
export const BACKFILL_PAGE_PAUSE_MS = 1_000;
/** No page is read while this many sent traces have not settled. */
export const BACKFILL_MAX_IN_FLIGHT = 100;
/** Queue groups one backfill's traces wait in, so at most this many are judged at once. */
export const BACKFILL_LANES = 4;
export const BACKFILL_MAX_ERROR_STREAK = 50;
/** Tries of a trace whose run throws, about ten minutes in all, before it counts as failed. */
export const BACKFILL_MAX_ATTEMPTS = 8;
/** How long a backfill may go without a page or a settled trace. */
export const BACKFILL_STALLED_MS = 45 * MINUTE_MS;
/** The newest traces a backfill leaves to the live evaluation. */
export const BACKFILL_SETTLE_MARGIN_MS = 10 * MINUTE_MS;
/** Up to this many stored traces a preview checks each one; above it, a sample. */
export const BACKFILL_EXACT_LIMIT = 5_000;
export const BACKFILL_SAMPLE_SIZE = 2_000;
/** Fewer sampled matches than this give an upper bound, not an estimate. */
const BACKFILL_FEW_MATCHES = 5;
/** How far a listed time may be from the trace's own: a superseded row names an older one. */
export const BACKFILL_TIME_SLACK_MS = DAY_MS;
/** How long after a trace its results are looked for. */
export const BACKFILL_RESULT_LOOKAHEAD_MS = 31 * DAY_MS;
/** The recent results a backfill's price is read from. */
export const BACKFILL_PRICE_WINDOW_MS = 30 * DAY_MS;
/** Running backfills one tick sends. */
export const BACKFILL_RUNS_PER_TICK = 1_000;
/** How long a sent trace's job id absorbs a resend. */
export const BACKFILL_ITEM_DEDUP_TTL_MS = 2 * DAY_MS;

/** Why a retried trace of a backfill that ended is not judged, as its skipped run records it. */
export const BACKFILL_ENDED_SKIP = {
  reason: "backfill_ended",
  details: "Skipped: the backfill that sent this trace ended before it was judged.",
} as const satisfies { reason: NonNullable<EvaluationResultColumns["reason"]>; details: string };

/** Why a sent trace is dropped once its evaluation is no longer the one that was confirmed. */
export const BACKFILL_CHANGED_SKIP =
  "The evaluation was changed or turned off after the backfill sent this trace";

/** Why an evaluation could not run on any trace, until its project's setup is put right. */
export const NOT_RUN_SKIP_REASONS = {
  unconfirmedOrganization: "organization_unconfirmed",
  azureNotConfigured: "azure_safety_not_configured",
  piiModelNotConfigured: EVALUATION_PII_MODEL_MISSING_SKIP_REASON,
  piiPlanRequired: EVALUATION_PII_PLAN_REQUIRED_SKIP_REASON,
  piiPriceNotAccepted: "pii_price_not_accepted",
  piiNotChargeable: "pii_not_chargeable",
} as const;

/** Whether a refusal's code is itself the reason of a skip: the check could not run at all. */
export function isNotRunSkipReason(code: string): boolean {
  return Object.values<string>(NOT_RUN_SKIP_REASONS).includes(code);
}

/** Skips by what stopped the evaluation, not by its evaluator: the trace was never judged. */
export const UNJUDGED_SKIP_REASONS: readonly string[] = [
  ...EVALUATION_SPEND_SKIP_REASONS,
  BACKFILL_ENDED_SKIP.reason,
  ...Object.values(NOT_RUN_SKIP_REASONS),
];

/** An evaluation a backfill can count and judge. */
export type BackfillTarget = Readonly<{
  monitor: MonitorWithEvaluator;
  query: string;
  plan: MonitorMatchPlan;
  /** Judges conversations, each on its last trace. */
  byConversation: boolean;
  /** A match carries the variables its row selected, as the micro-batch sends them. */
  carriesVariables: boolean;
}>;

export type BackfillEligibility =
  | Readonly<{ kind: "eligible"; target: BackfillTarget }>
  | Readonly<{ kind: "refused"; refusal: OnlineEvaluationBackfillRefusal }>;

export function backfillEligibilityOf(monitor: MonitorWithEvaluator): BackfillEligibility {
  const refused = (refusal: OnlineEvaluationBackfillRefusal) =>
    ({ kind: "refused", refusal }) as const;
  if (!monitor.enabled) return refused("off");
  if (monitor.executionMode !== "ON_MESSAGE") return refused("not_on_arrival");
  if (monitor.level === "batch") return refused("batch_level");
  if (!monitor.query) return refused("no_query");
  const { query, matchPlan: plan } = monitor;
  if (plan?.version !== MONITOR_MATCH_PLAN_VERSION) return refused("outdated_query");
  if (monitorRunsAfterOf(plan).length > 0) return refused("runs_after_another");
  const byConversation = runsAtConversationLevel(monitor) && readsConversationsView(query);
  const onMicrobatch = runsOnMicrobatch(monitor);
  const onArrival = monitor.level === "trace" && arrivingTracePlan(plan).kind === "streaming";
  if (!byConversation && !onMicrobatch && !onArrival) return refused("outdated_query");
  return {
    kind: "eligible",
    target: {
      monitor,
      query,
      plan,
      byConversation,
      carriesVariables: byConversation || onMicrobatch,
    },
  };
}

/** The range asked for: from the oldest trace kept, to before what the live evaluation judges. */
export function backfillRangeOf({
  from,
  nowMs,
  retentionDays,
  target,
}: {
  from: number;
  nowMs: number;
  retentionDays: number;
  target: Pick<BackfillTarget, "plan" | "byConversation">;
}): { from: number; to: number } {
  const quietMs = target.byConversation ? (target.plan.end?.quietMinutes ?? 0) * MINUTE_MS : 0;
  const to = nowMs - Math.max(BACKFILL_SETTLE_MARGIN_MS, quietMs);
  const oldestKept = retentionDays > 0 ? nowMs - retentionDays * DAY_MS : 0;
  return { from: Math.min(Math.max(from, oldestKept), to), to };
}

/** Names the evaluation as it is now, so a start is refused when it changed since its preview. */
export function backfillRevisionOf(
  monitor: Pick<MonitorWithEvaluator, "updatedAt" | "evaluator">,
): string {
  return `${monitor.updatedAt.getTime()}:${monitor.evaluator?.version ?? ""}`;
}

/** Whether a live run would find something to judge: not on a trace blocked before its answer. */
export function isBackfillJudgeable({
  target,
  trace,
}: {
  target: Pick<BackfillTarget, "byConversation">;
  trace: TraceCandidate;
}): boolean {
  return target.byConversation || !trace.isBlockedWithoutOutput;
}

/** Whether the evaluation's sample rate picks the trace, or its conversation at that level. */
export function isBackfillSampled({
  target,
  trace,
}: {
  target: BackfillTarget;
  trace: TraceCandidate;
}): boolean {
  if (target.byConversation && !trace.conversationId) return false;
  return isEvaluationSampled({
    traceId: target.byConversation ? `conversation:${trace.conversationId}` : trace.traceId,
    monitorId: target.monitor.id,
    sample: target.monitor.sample,
  });
}

/** The day of the range a page is read from, in UTC and newest first; none once all was read. */
export function findBackfillDay({
  range,
  cursor,
}: {
  range: Readonly<{ from: number; to: number }>;
  cursor: BackfillCursor | null;
}): { from: number; to: number }[] {
  // A cursor without a trace stands before the whole of its moment, else within it.
  const end = cursor ? cursor.occurredAt + (cursor.traceId === "" ? 0 : 1) : range.to;
  const to = Math.min(end, range.to);
  if (to <= range.from) return [];
  return [{ from: Math.max(range.from, Math.floor((to - 1) / DAY_MS) * DAY_MS), to }];
}

/** Where the walk stands once a day has no more traces. */
export function afterBackfillDay(day: Readonly<{ from: number }>): BackfillCursor {
  return { occurredAt: day.from, traceId: "" };
}

/** How many sent traces have not settled. */
export function backfillInFlight(
  row: Pick<BackfillRecord, "sent" | "judged" | "skipped" | "failed">,
): number {
  return row.sent - row.judged - row.skipped - row.failed;
}

export type BackfillStep =
  | Readonly<{ kind: "read"; limit: number }>
  | Readonly<{ kind: "wait" }>
  | Readonly<{
      kind: "end";
      status: "done" | "stopped";
      reason: OnlineEvaluationBackfillStopReason | null;
    }>;

/** What a running backfill does next: read a page, wait for its sent traces, or end. */
export function backfillStepOf({
  row,
  workerSinceMs,
  nowMs,
}: {
  row: BackfillRecord;
  /** When the asking worker came up: before it, the job may have stood still for want of one. */
  workerSinceMs: number;
  nowMs: number;
}): BackfillStep {
  const left = ONLINE_EVALUATION_BACKFILL_MAX_JUDGED - row.sent;
  const inFlight = backfillInFlight(row);
  const hasStalled = nowMs - Math.max(row.progressedAtMs, workerSinceMs) >= BACKFILL_STALLED_MS;
  if (row.readAll || left <= 0) {
    if (inFlight > 0 && !hasStalled) return { kind: "wait" };
    return { kind: "end", status: "done", reason: row.readAll ? null : "limit" };
  }
  if (hasStalled) return { kind: "end", status: "stopped", reason: "stalled" };
  if (inFlight >= BACKFILL_MAX_IN_FLIGHT) return { kind: "wait" };
  return { kind: "read", limit: Math.min(BACKFILL_PAGE_SIZE, left) };
}

/** One of how many traces a sample takes, to hold about `BACKFILL_SAMPLE_SIZE`. */
export function backfillSampleStep(storedTraces: number): number {
  return Math.max(1, Math.floor(storedTraces / BACKFILL_SAMPLE_SIZE));
}

/** Rounded up to its leading digit: 137 reads 200. */
function roundedUp(value: number): number {
  const unit = 10 ** Math.floor(Math.log10(Math.max(1, value)));
  return Math.ceil(value / unit) * unit;
}

/**
 * A sample's matches as a count over everything stored. Under five, chance decides the figure, so
 * it is the most the range is likely to hold: the count, two deviations and three more.
 */
export function scaledBackfillCount({
  found,
  sampled,
  storedTraces,
}: {
  found: number;
  sampled: number;
  storedTraces: number;
}): { count: number; precision: OnlineEvaluationBackfillPrecision } {
  if (sampled >= storedTraces) return { count: found, precision: "exact" };
  if (sampled === 0) return { count: storedTraces, precision: "fewer_than" };
  const scale = storedTraces / sampled;
  if (found >= BACKFILL_FEW_MATCHES) {
    return { count: Math.round(found * scale), precision: "about" };
  }
  const bound = roundedUp((found + 2 * Math.sqrt(found) + 3) * scale);
  return { count: Math.min(storedTraces, bound), precision: "fewer_than" };
}

/**
 * How many traces a backfill judges: its matches scaled to everything stored, cut to the share
 * of the `checked` ones that `met` the evaluation's kept conditions, and to its own limit.
 */
export function backfillToJudgeOf({
  found,
  met,
  checked,
  sampled,
  storedTraces,
}: {
  found: number;
  met: number;
  checked: number;
  sampled: number;
  storedTraces: number;
}): { count: number; precision: OnlineEvaluationBackfillPrecision; isOverLimit: boolean } {
  const sent = scaledBackfillCount({ found, sampled, storedTraces });
  const isPartial = checked < found;
  const judged = scaledBackfillCount({
    found: met,
    sampled: isPartial ? Math.max(1, Math.floor((sampled * checked) / found)) : sampled,
    storedTraces,
  });
  // The limit counts every sent trace, the ones the conditions then leave out included.
  const share = Math.min(1, ONLINE_EVALUATION_BACKFILL_MAX_JUDGED / Math.max(1, sent.count));
  const count = Math.min(sent.count, judged.count);
  return {
    count: Math.round(count * share),
    precision: judged.precision,
    isOverLimit: sent.count > ONLINE_EVALUATION_BACKFILL_MAX_JUDGED,
  };
}

/** What a sample found, at its share of everything stored; none found reads as none. */
export function shareOfStored({
  found,
  sampled,
  storedTraces,
}: {
  found: number;
  sampled: number;
  storedTraces: number;
}): number {
  return sampled === 0 ? 0 : Math.round((found * Math.max(sampled, storedTraces)) / sampled);
}

/** The same trace sent again by the same backfill is the same evaluation, so it is judged once. */
export function backfillEvaluationId({
  backfillId,
  traceId,
}: {
  backfillId: string;
  traceId: string;
}): string {
  const digest = createHash("sha256").update(`${backfillId}\0${traceId}`).digest("hex");
  return `eval_${digest.slice(0, 32)}`;
}

/** The queue group a sent trace waits in, by its backfill and the hash of its trace. */
export function backfillLaneOf({
  backfillId,
  traceId,
}: {
  backfillId: string;
  traceId: string;
}): string {
  const lane = createHash("sha256").update(traceId).digest().readUInt32BE(0) % BACKFILL_LANES;
  return `backfill:${backfillId}:${lane}`;
}

/** A sent trace's job identity; a resent page is absorbed by it. */
export function backfillItemJobId(
  data: Pick<ExecuteEvaluationCommandData, "tenantId" | "traceId" | "backfill">,
): string {
  return `exec:${data.tenantId}:backfill:${data.backfill?.id ?? ""}:${data.traceId}`;
}
