import {
  deriveVerdictPassed,
  type EvaluationCompletedEventData,
  type EvaluationReportedEventData,
} from "@langwatch/evaluation-contract";
import { GroupQueueError } from "@langwatch/group-queue";
import { nowInstant } from "@langwatch/time";
import type { RecordEvaluationOutcomeCommandData } from "@langwatch/trace-contract";

import type { TraceEvaluationRuns } from "../channels/trace-evaluation-runs.channel.ts";
import { isWithinTraceAnchorReach } from "../rules/trace-anchor-reach.rules.ts";
import {
  boundedOutcomeCommand,
  EVALUATED_TRACE_WAIT_MS,
  evaluatedTraceRetryAfterMs,
  evaluatedTraceWaitOf,
  EVALUATION_RUN_WAIT_MS,
  evaluationRunRetryAfterMs,
} from "../rules/trace-evaluation-analytics.rules.ts";
import type { TraceAnchorService } from "./trace-anchor.service.ts";
import type { TraceProcessingCommandsService } from "./trace-processing-commands.service.ts";

/** The evaluation event a peer subscriber is handed: its tenant, aggregate, instants and id. */
export interface EvaluationEventContext {
  tenantId: string;
  aggregateId: string;
  occurredAt: number;
  /** When evaluation appended the event, by our clock: what the wait for its trace counts from. */
  createdAt: number;
  eventId: string;
}

/** An outcome on its way to its trace, before the trace's OccurredAt is known. */
export type PendingEvaluationOutcome = Omit<
  RecordEvaluationOutcomeCommandData,
  "tenantId" | "occurredAt" | "idempotencyKey"
>;

/**
 * A run the COMPLETED event names that evaluation has not written yet. Within the wait it is a
 * planned wait that spends no attempt; past it, an ordinary failure, so the job dead-letters.
 */
export class EvaluationRunNotYetReadableError extends GroupQueueError {
  constructor({ evaluationId, retryAfterMs }: { evaluationId: string; retryAfterMs?: number }) {
    super({
      queueName: "trace",
      operation: "recordEvaluationOutcome",
      message: `evaluation run ${evaluationId} is not readable yet; its outcome is retried`,
      retryAfterMs,
      waiting: retryAfterMs !== undefined,
    });
    this.name = "EvaluationRunNotYetReadableError";
  }
}

/**
 * A trace an evaluation names that trace analytics has not stored yet: a planned wait, re-run
 * after the delay it names without spending an attempt. The REPORTED lane batches per trace, so
 * the delay holds back only outcomes waiting on that same trace.
 */
export class EvaluatedTraceNotYetStoredError extends GroupQueueError {
  constructor({ traceId, retryAfterMs }: { traceId: string; retryAfterMs: number }) {
    super({
      queueName: "trace",
      operation: "recordEvaluationOutcome",
      message: `trace ${traceId} is not stored yet; its evaluation outcome is retried`,
      retryAfterMs,
      waiting: true,
    });
    this.name = "EvaluatedTraceNotYetStoredError";
  }
}

/** One evaluation event's outcome, before its trace's OccurredAt is read. */
type OutcomeEvent = Readonly<{
  context: EvaluationEventContext;
  traceId: string | null | undefined;
  outcome: Omit<PendingEvaluationOutcome, "traceId" | "evaluationOccurredAt" | "sourceEventId">;
}>;

type TraceEvaluationOutcomeDependencies = Readonly<{
  evaluations: Pick<TraceEvaluationRuns, "findRunByEvaluationId">;
  anchors: Pick<TraceAnchorService, "traceAnchors">;
  commands: Pick<TraceProcessingCommandsService, "recordEvaluationOutcomes">;
  logger: Readonly<{ warn(payload: Readonly<Record<string, unknown>>, message: string): void }>;
  /** The clock an evaluation's time is bounded by, injected for test determinism. */
  now?: () => number;
}>;

/**
 * Records an evaluation's outcome on its trace from evaluation's COMPLETED and REPORTED events,
 * stamped with the trace's OccurredAt so the trace fold reads it back (trace ADR-003).
 * Spec: specs/trace/trace-evaluation-analytics.feature
 */
export class TraceEvaluationOutcomeService {
  private readonly now: () => number;

  private constructor(private readonly deps: TraceEvaluationOutcomeDependencies) {
    this.now = deps.now ?? (() => nowInstant().epochMilliseconds);
  }

  static create(deps: TraceEvaluationOutcomeDependencies): TraceEvaluationOutcomeService {
    return new TraceEvaluationOutcomeService(deps);
  }

  /** COMPLETED carries the outcome only: identity comes from evaluation's run. */
  async recordCompleted({
    data,
    context,
  }: {
    data: Pick<EvaluationCompletedEventData, "evaluationId" | "status" | "passed" | "label">;
    context: EvaluationEventContext;
  }): Promise<void> {
    const run = await this.deps.evaluations.findRunByEvaluationId({
      tenantId: context.tenantId,
      evaluationId: data.evaluationId,
    });
    if (!run) {
      const waitedMs = this.now() - context.createdAt;
      throw new EvaluationRunNotYetReadableError({
        evaluationId: data.evaluationId,
        ...(waitedMs <= EVALUATION_RUN_WAIT_MS && {
          retryAfterMs: evaluationRunRetryAfterMs(waitedMs),
        }),
      });
    }
    await this.recordFromEvent({
      context,
      traceId: run.traceId,
      outcome: {
        evaluationId: data.evaluationId,
        evaluatorName: run.evaluatorName,
        isGuardrail: run.isGuardrail,
        status: data.status,
        passed: deriveVerdictPassed(data),
        label: data.label ?? null,
      },
    });
  }

  /** REPORTED carries identity and outcome together. */
  async recordReported({
    data,
    context,
  }: {
    data: Pick<
      EvaluationReportedEventData,
      "evaluationId" | "evaluatorName" | "traceId" | "isGuardrail" | "status" | "passed" | "label"
    >;
    context: EvaluationEventContext;
  }): Promise<void> {
    await this.recordFromEvent({
      context,
      traceId: data.traceId,
      outcome: {
        evaluationId: data.evaluationId,
        evaluatorName: data.evaluatorName ?? null,
        isGuardrail: data.isGuardrail ?? false,
        status: data.status,
        passed: deriveVerdictPassed(data),
        label: data.label ?? null,
      },
    });
  }

  /**
   * A batch of REPORTED events, which the subscriber queues per trace: one anchor read, one
   * batched send of every outcome whose trace is stored, then the retry for the rest.
   */
  async recordReportedBatch(
    items: readonly {
      data: Pick<
        EvaluationReportedEventData,
        "evaluationId" | "evaluatorName" | "traceId" | "isGuardrail" | "status" | "passed" | "label"
      >;
      context: EvaluationEventContext;
    }[],
  ): Promise<void> {
    await this.recordFromEvents(
      items.map(({ data, context }) => ({
        context,
        traceId: data.traceId,
        outcome: {
          evaluationId: data.evaluationId,
          evaluatorName: data.evaluatorName ?? null,
          isGuardrail: data.isGuardrail ?? false,
          status: data.status,
          passed: deriveVerdictPassed(data),
          label: data.label ?? null,
        },
      })),
    );
  }

  private async recordFromEvent(event: OutcomeEvent): Promise<void> {
    await this.recordFromEvents([event]);
  }

  /**
   * Records every outcome whose trace is stored before failing for one that is not, so a late
   * trace never holds back the others; the retry records them again under the same idempotency
   * key, which the store drops.
   */
  private async recordFromEvents(events: readonly OutcomeEvent[]): Promise<void> {
    const waiting = events.flatMap((event) => {
      const wait = evaluatedTraceWaitOf(event.traceId);
      if (wait !== "none" && event.traceId) {
        return [{ ...event, traceId: event.traceId, wait } satisfies TracedOutcomeEvent];
      }
      this.deps.logger.warn(
        { tenantId: event.context.tenantId, evaluationId: event.outcome.evaluationId },
        "skipped an evaluation outcome that names no trace",
      );
      return [];
    });
    const commands: RecordEvaluationOutcomeCommandData[] = [];
    const notYetStored: { traceId: string; retryAfterMs: number }[] = [];
    for (const [tenantId, ofTenant] of groupByTenant(waiting)) {
      const anchors = await this.deps.anchors.traceAnchors({
        tenantId,
        traces: ofTenant.map(({ traceId, context }) => ({ traceId, nearMs: context.occurredAt })),
        purpose: { kind: "event", eventId: ofTenant[0]!.context.eventId },
      });
      const nowMs = this.now();
      for (const event of ofTenant) {
        const resolved = resolveOutcome({ event, tenantId, anchors, nowMs });
        if (resolved.kind === "record") commands.push(resolved.command);
        else if (resolved.kind === "wait") notYetStored.push(resolved);
        else {
          this.deps.logger.warn(
            { tenantId, traceId: event.traceId, evaluationId: event.outcome.evaluationId },
            resolved.message,
          );
        }
      }
    }
    if (commands.length > 0) await this.deps.commands.recordEvaluationOutcomes(commands);
    const [first, ...rest] = notYetStored;
    if (first) {
      const retryAfterMs = Math.min(first.retryAfterMs, ...rest.map((each) => each.retryAfterMs));
      throw new EvaluatedTraceNotYetStoredError({ traceId: first.traceId, retryAfterMs });
    }
  }
}

type TracedOutcomeEvent = OutcomeEvent & { traceId: string; wait: "once" | "ladder" };

function groupByTenant(events: readonly TracedOutcomeEvent[]): Map<string, TracedOutcomeEvent[]> {
  const byTenant = new Map<string, TracedOutcomeEvent[]>();
  for (const event of events) {
    byTenant.set(event.context.tenantId, [...(byTenant.get(event.context.tenantId) ?? []), event]);
  }
  return byTenant;
}

/** What becomes of one outcome once its trace's OccurredAt was looked up. */
type ResolvedOutcome =
  | { kind: "record"; command: RecordEvaluationOutcomeCommandData }
  | { kind: "wait"; traceId: string; retryAfterMs: number }
  | { kind: "skip"; message: string };

function resolveOutcome({
  event: { context, traceId, wait, outcome },
  tenantId,
  anchors,
  nowMs,
}: {
  event: TracedOutcomeEvent;
  tenantId: string;
  anchors: ReadonlyMap<string, number>;
  nowMs: number;
}): ResolvedOutcome {
  // The batch shares one read; an anchor outside this report's own range is not its to take.
  const found = anchors.get(traceId);
  const occurredAt =
    found !== undefined &&
    isWithinTraceAnchorReach({ occurredAtMs: found, nearMs: context.occurredAt })
      ? found
      : undefined;
  if (occurredAt !== undefined) {
    return {
      kind: "record",
      command: boundedOutcomeCommand({
        command: {
          ...outcome,
          tenantId,
          traceId,
          occurredAt,
          evaluationOccurredAt: context.occurredAt,
          sourceEventId: context.eventId,
          idempotencyKey: `${tenantId}:${traceId}:evaluation-outcome:${context.eventId}`,
        },
        nowMs,
      }),
    };
  }
  // Main joined at read time, so a late trace still matched: wait for it while it may come.
  const waitedMs = nowMs - context.createdAt;
  if (wait === "ladder" && waitedMs <= EVALUATED_TRACE_WAIT_MS) {
    return { kind: "wait", traceId, retryAfterMs: evaluatedTraceRetryAfterMs(waitedMs) };
  }
  return {
    kind: "skip",
    message:
      wait === "once"
        ? "skipped an evaluation outcome whose all-zero trace is not stored"
        : "skipped an evaluation outcome whose trace was not stored within the wait",
  };
}
