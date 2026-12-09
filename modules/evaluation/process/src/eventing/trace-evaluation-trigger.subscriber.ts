import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { GroupQueueError } from "@langwatch/group-queue";
import { generate } from "@langwatch/ksuid";
import type { MonitorSummary } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import { spanSchema } from "@langwatch/otlp/trace-request";
import { nowInstant } from "@langwatch/time";
import {
  BLANK_TRACE_ID_SKIPPED,
  MAX_PROCESSED_SPANS,
  originResolvedEventDataSchema,
  passesTraceOriginGuards,
  SPAN_RECEIVED_EVENT_TYPE,
  SYNTHETIC_TRACE_SPAN_NAMES,
  traceAddressingOf,
  type TraceSummaryData,
  type TraceSummaryLookupInput,
  withResolvedOrigin,
} from "@langwatch/trace-contract";
import { z } from "zod";

import type {
  EvaluationLoopBlockReason,
  EvaluationLoopMetrics,
} from "../features/execution/services/evaluation-loop-metrics.service.ts";
import { buildTraceEvaluationFields } from "../rules/evaluation-trace-fields.rules.ts";

/** Main's 30s quiet window per trace, before the trace's monitors are offered it. */
export const TRACE_EVALUATION_TRIGGER_SETTLE_MS = 30_000;

/** How long, from when trace appended the event, the trigger waits for a fold that lags. */
export const TRACE_EVALUATION_TRIGGER_SUMMARY_WAIT_MS = 30 * 60_000;

/** The shortest and the longest wait between two looks for the summary. */
export const TRACE_EVALUATION_TRIGGER_SUMMARY_RETRY_MS = { min: 5_000, max: 5 * 60_000 } as const;

/** Half the time waited so far, within bounds: about a dozen looks across the wait. */
export function summaryRetryAfterMs(waitedMs: number): number {
  const { min, max } = TRACE_EVALUATION_TRIGGER_SUMMARY_RETRY_MS;
  return Math.min(Math.max(Math.floor(waitedMs / 2), min), max);
}

/**
 * The trace's summary has not folded yet: a planned wait on trace's fold, so the queue re-runs
 * the trigger after the named delay without spending an attempt or counting a failure.
 */
export class TraceSummaryNotFoldedError extends GroupQueueError {
  constructor({ traceId, retryAfterMs }: { traceId: string; retryAfterMs: number }) {
    super({
      queueName: "evaluation",
      operation: "traceEvaluationTrigger",
      message: `trace ${traceId} has no folded summary yet; the evaluation trigger waits for it`,
      retryAfterMs,
      waiting: true,
    });
    this.name = "TraceSummaryNotFoldedError";
  }
}

/** All of span_received the trigger reads: the span's name and its attributes. */
export const traceEvaluationTriggerSpanSchema = z.object({
  span: spanSchema.pick({ name: true, attributes: true }),
});

/** origin_resolved's origin: the trigger can run before the summary has folded it. */
export const traceEvaluationTriggerOriginSchema = originResolvedEventDataSchema.pick({
  origin: true,
});

/** The trace event in front of the trigger: its instants, span attributes and resolved origin. */
interface TraceEvaluationTriggerEvent {
  type: string;
  occurredAt: number;
  /** When trace appended the event; staleness is judged by it (a late origin is back-dated). */
  createdAt?: number;
  spanAttributes?: { key: string; value: unknown }[];
  origin?: string;
}

interface TraceEvaluationTriggerDeps {
  /** Trace's folded summary, read at handling (§9: the folded state is read through TraceApi). */
  findSummary: (input: TraceSummaryLookupInput) => Promise<TraceSummaryData | null>;
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  monitors: { getEnabledOnMessageMonitors(projectId: string): Promise<MonitorSummary[]> };
  /** Evaluation's own executeEvaluation sender, which owns the delay and the dedup. */
  queueTraceEvaluation: (data: ExecuteEvaluationCommandData) => Promise<void>;
  /** How an operator sees the loop guard firing. */
  metrics: EvaluationLoopMetrics;
  /** The clock the summary wait counts on, injected for test determinism. */
  now?: () => number;
}

const CAUSALITY_LOOP_GUARD_DISABLED_FLAG = "ops_es_causality_loop_guard_disabled";

/**
 * The application's `KSUID_RESOURCES.EVALUATION`. The prefix is part of every
 * evaluation id ever written, so it is a literal here and pinned by literal in
 * the test.
 */
const EVALUATION_KSUID_RESOURCE = "eval";

const CAUSALITY_DEPTH_ATTR = "langwatch.reserved.causality_depth";

const logger = createLogger("langwatch:evaluation:trace-evaluation-trigger");

/** Pre-enqueue relevance: a synthetic span (feedback via /api/track_event) never re-triggers. */
export function isDispatchableTraceSpan(
  data: z.output<typeof traceEvaluationTriggerSpanSchema>,
): boolean {
  return !SYNTHETIC_TRACE_SPAN_NAMES.has(data.span.name);
}

/**
 * Evaluation's peer reaction to trace's span_received and origin_resolved: with no enabled
 * on-message monitor it stops; else it reads the folded summary, applies the guards and queues
 * one evaluation per monitor. A missing summary is waited for, bounded in time.
 */
export function createTraceEvaluationTrigger(
  deps: TraceEvaluationTriggerDeps,
): (input: {
  tenantId: string;
  traceId: string;
  event: TraceEvaluationTriggerEvent;
}) => Promise<void> {
  const now = deps.now ?? (() => nowInstant().epochMilliseconds);
  return async ({ tenantId, traceId, event }) => {
    const addressing = traceAddressingOf({
      traceId,
      tenantId,
      consumer:
        event.type === SPAN_RECEIVED_EVENT_TYPE
          ? "evaluation_processing.traceEvaluationTrigger"
          : "evaluation_processing.traceOriginEvaluationTrigger",
    });
    if (!addressing.addresses) {
      logger.warn(addressing.skip, BLANK_TRACE_ID_SKIPPED);
      return;
    }
    // Monitors first: the Postgres read is cheaper than the summary read and its waits.
    const monitors = await deps.monitors.getEnabledOnMessageMonitors(tenantId);
    if (monitors.length === 0) return;
    // Anchored on the event's own time; a full miss reads 31 days once, so retries stay cheap.
    const folded = await deps.findSummary({
      projectId: tenantId,
      traceId,
      occurredAtMs: event.occurredAt,
    });
    if (!folded) {
      waitForSummary({ tenantId, traceId, event, now });
      return;
    }
    const foldState = withResolvedOrigin(folded, event.origin);
    if (!passesTraceOriginGuards(event, foldState)) return;
    if (hasReachedProcessingCap({ tenantId, traceId, foldState })) return;
    if (await causalityLoopGuardFired({ deps, event, foldState, tenantId, traceId })) return;

    await dispatchEvaluations({
      deps,
      monitors,
      tenantId,
      traceId,
      foldState,
      occurredAt: event.occurredAt,
    });
  };
}

/** Throws a planned wait while the fold may still land; past the bound it only warns. */
function waitForSummary({
  tenantId,
  traceId,
  event,
  now,
}: {
  tenantId: string;
  traceId: string;
  event: TraceEvaluationTriggerEvent;
  now: () => number;
}): void {
  // Bounded in time: a summary that never folds must not keep a trigger waiting forever.
  const waitedMs = now() - (event.createdAt ?? event.occurredAt);
  if (waitedMs <= TRACE_EVALUATION_TRIGGER_SUMMARY_WAIT_MS) {
    throw new TraceSummaryNotFoldedError({
      traceId,
      retryAfterMs: summaryRetryAfterMs(waitedMs),
    });
  }
  logger.warn(
    { tenantId, observedTraceId: traceId, eventType: event.type, waitedMs },
    "Skipping evaluation dispatch: trace has no folded summary after the settle window and its wait",
  );
}

/** Oversized-trace guard: skips eval past MAX_PROCESSED_SPANS. Keeps data, drops work only. */
function hasReachedProcessingCap({
  tenantId,
  traceId,
  foldState,
}: {
  tenantId: string;
  traceId: string;
  foldState: TraceSummaryData;
}): boolean {
  if (foldState.spanCount < MAX_PROCESSED_SPANS) return false;
  // Log once, on the first crossing only: a runaway trace would otherwise warn per span.
  if (foldState.spanCount === MAX_PROCESSED_SPANS) {
    logger.warn(
      {
        tenantId,
        observedTraceId: traceId,
        spanCount: foldState.spanCount,
        cap: MAX_PROCESSED_SPANS,
      },
      "Skipping evaluation dispatch: trace reached the processing cap (spans still stored)",
    );
  }
  return true;
}

/**
 * Causality loop guard: depth >= 1 (evaluator-emitted) skips dispatch, depth 0
 * triggers normally. A non-span event falls back to the folded depth.
 */
async function causalityLoopGuardFired({
  deps,
  event,
  foldState,
  tenantId,
  traceId,
}: {
  deps: TraceEvaluationTriggerDeps;
  event: TraceEvaluationTriggerEvent;
  foldState: TraceSummaryData;
  tenantId: string;
  traceId: string;
}): Promise<boolean> {
  const guardDisabled = await deps.featureFlags.isEnabled(CAUSALITY_LOOP_GUARD_DISABLED_FLAG, {
    kind: "system",
  });
  if (guardDisabled) {
    logger.warn(
      { tenantId, observedTraceId: traceId },
      "ops_es_causality_loop_guard_disabled is on, loop guard bypassed",
    );
    return false;
  }

  const reason =
    event.type === SPAN_RECEIVED_EVENT_TYPE
      ? detectCausalityLoop({ spanAttributes: event.spanAttributes })
      : detectFoldedCausalityLoop({ foldState });
  if (!reason) return false;

  // Tenant attribution lives in the log line, not the metric label (unbounded cardinality).
  deps.metrics.loopBlocked(reason);
  logger.warn(
    { tenantId, observedTraceId: traceId, reason },
    "Skipping evaluation dispatch — causality loop guard fired",
  );
  return true;
}

/** Causality-loop detection on a single incoming span_received event. */
export function detectCausalityLoop(params: {
  spanAttributes: { key: string; value: unknown }[] | undefined | null;
}): EvaluationLoopBlockReason | null {
  const depth = extractCausalityDepthFromOtlpAttrs(params.spanAttributes);
  if (depth >= 1) return "depth_direct";
  return null;
}

/** The deferred-origin path (`origin_resolved`, no span payload) reads the folded depth. */
export function detectFoldedCausalityLoop(params: {
  foldState: Pick<TraceSummaryData, "attributes">;
}): EvaluationLoopBlockReason | null {
  const depth = Number(params.foldState.attributes?.[CAUSALITY_DEPTH_ATTR]);
  if (Number.isFinite(depth) && depth >= 1) return "depth_fold";
  return null;
}

/** OTLP AnyValue in any encoding that parses to a finite number. */
function parseNumericAttrValue(value: unknown): number | undefined {
  let raw: unknown = value;
  if (value && typeof value === "object") {
    const anyValue = value as Record<string, unknown>;
    raw = anyValue.intValue ?? anyValue.stringValue ?? anyValue.doubleValue ?? value;
  }
  const parsedFromString = typeof raw === "string" ? Number.parseInt(raw, 10) : NaN;
  const n = typeof raw === "number" ? raw : parsedFromString;
  return Number.isFinite(n) ? n : undefined;
}

function extractCausalityDepthFromOtlpAttrs(
  attrs: { key: string; value: unknown }[] | undefined | null,
): number {
  if (!Array.isArray(attrs)) return 0;
  for (const attr of attrs) {
    if (attr?.key !== CAUSALITY_DEPTH_ATTR) continue;
    const n = parseNumericAttrValue(attr.value);
    if (n !== undefined && n > 0) return n;
  }
  return 0;
}

async function dispatchEvaluations({
  deps,
  monitors,
  tenantId,
  traceId,
  foldState,
  occurredAt,
}: {
  deps: TraceEvaluationTriggerDeps;
  monitors: readonly MonitorSummary[];
  tenantId: string;
  traceId: string;
  foldState: TraceSummaryData;
  occurredAt: number;
}): Promise<void> {
  // One executeEvaluation command per monitor; the command's dedup and delay handle the rest.
  const traceFields = buildTraceEvaluationFields(foldState);
  for (const monitor of monitors) {
    const evaluationId = generate(EVALUATION_KSUID_RESOURCE).toString();
    try {
      await deps.queueTraceEvaluation({
        tenantId,
        traceId,
        evaluationId,
        evaluatorId: monitor.id,
        evaluatorType: monitor.checkType,
        evaluatorName: monitor.evaluator?.name ?? monitor.name,
        isGuardrail: false,
        occurredAt,
        threadIdleTimeout: monitor.threadIdleTimeout ?? undefined,
        ...traceFields,
      });
      // An end on arrival is checked per trace, beside the delayed quiet end (ADR-260).
      if (monitor.endsOnArrival && monitor.threadIdleTimeout && traceFields.threadId) {
        await deps.queueTraceEvaluation({
          tenantId,
          traceId,
          evaluationId: generate(EVALUATION_KSUID_RESOURCE).toString(),
          evaluatorId: monitor.id,
          evaluatorType: monitor.checkType,
          evaluatorName: monitor.evaluator?.name ?? monitor.name,
          isGuardrail: false,
          occurredAt,
          conversation: { stage: "arrival" },
          ...traceFields,
        });
      }
      // A quiet end per trace: only the conversation's latest trace still matches when it runs.
      if (monitor.runsConversationQuery && monitor.threadIdleTimeout && traceFields.threadId) {
        await deps.queueTraceEvaluation({
          tenantId,
          traceId,
          evaluationId: generate(EVALUATION_KSUID_RESOURCE).toString(),
          evaluatorId: monitor.id,
          evaluatorType: monitor.checkType,
          evaluatorName: monitor.evaluator?.name ?? monitor.name,
          isGuardrail: false,
          occurredAt,
          threadIdleTimeout: monitor.threadIdleTimeout,
          conversation: { stage: "ended" },
          ...traceFields,
        });
      }
    } catch (error) {
      logger.error(
        {
          tenantId,
          traceId,
          evaluationId,
          evaluatorId: monitor.id,
          error: error instanceof Error ? error.message : String(error),
        },
        "Failed to send executeEvaluation command",
      );
    }
  }

  logger.debug(
    { tenantId, traceId, monitorCount: monitors.length },
    "Sent executeEvaluation commands for trace",
  );
}
