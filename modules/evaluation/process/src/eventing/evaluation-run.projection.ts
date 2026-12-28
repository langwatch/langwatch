import {
  type EvaluationRunData,
  type EvaluationResultColumns,
  type EvaluationAttemptFailedEvent,
  type EvaluationCompletedEvent,
  type EvaluationReportedEvent,
  type EvaluationScheduledEvent,
  type EvaluationStartedEvent,
  EVALUATION_PROJECTION_VERSIONS,
  evaluationAttemptFailedEventSchema,
  evaluationCompletedEventSchema,
  evaluationReportedEventSchema,
  evaluationScheduledEventSchema,
  evaluationStartedEventSchema,
  deriveVerdictPassed,
  deriveVerdictScore,
  isAuditEvaluationReport,
  redactedText,
} from "@langwatch/evaluation-contract";
import {
  type FoldProjectionOptions,
  type FoldProjectionStore,
  AbstractFoldProjection,
  type FoldEventHandlers,
} from "@langwatch/eventing";

import { holdsLaterReport } from "../rules/evaluation-reported-again.rules.ts";
import { isFinishedRunStatus } from "../rules/evaluation-stuck-run.rules.ts";

/** The result columns a terminal event carries; an event written before them records none. */
function resultColumnsOf(data: EvaluationResultColumns) {
  return {
    origin: data.origin ?? null,
    engine: data.engine ?? null,
    judgedOn: data.judgedOn ?? null,
    reason: data.reason ?? null,
    conversationId: data.conversationId ?? null,
    costUsd: data.costUsd ?? null,
    judgeInputTokens: data.judgeInputTokens ?? null,
    judgeCacheReadTokens: data.judgeCacheReadTokens ?? null,
    batchPeriodEnd: data.batchPeriodEnd ?? null,
  };
}

const evaluationRunEvents = [
  evaluationScheduledEventSchema,
  evaluationStartedEventSchema,
  evaluationCompletedEventSchema,
  evaluationReportedEventSchema,
  evaluationAttemptFailedEventSchema,
] as const;

/**
 * Details as folded: a verdict's explanation as the judge wrote it, anything else with its
 * key-shaped strings redacted. A folded error keeps its own words, SDK-reported ones included.
 */
function keptOrRedactedDetails<T extends string | null>({
  status,
  details,
}: {
  status: string;
  details: T;
}): T {
  return status === "processed" ? details : redactedText(details);
}

/**
 * Type-safe fold projection for evaluation run state. Implements FoldEventHandlers;
 * events applied in order: scheduled → in_progress (each failed attempt) → terminal
 * (processed/error/skipped). A terminal run keeps its attempts and has no next attempt.
 */
export class EvaluationRunFoldProjection
  extends AbstractFoldProjection<
    EvaluationRunData,
    typeof evaluationRunEvents,
    "createdAt",
    "updatedAt",
    "LastEventOccurredAt"
  >
  implements FoldEventHandlers<typeof evaluationRunEvents, EvaluationRunData>
{
  static create(deps: {
    store: FoldProjectionStore<EvaluationRunData>;
  }): EvaluationRunFoldProjection {
    return new EvaluationRunFoldProjection(deps);
  }

  readonly name = "evaluationRun";
  readonly version = EVALUATION_PROJECTION_VERSIONS.STATE;
  readonly store: FoldProjectionStore<EvaluationRunData>;
  override options: FoldProjectionOptions = {
    eventOrdering: "acceptedAt",
    // An evaluation reported again keeps one idempotency key, and its latest result.
    lastCopyWins: true,
    // evaluation_runs is what customers and automations read, so no audit gets a row (ADR-245).
    enqueue: { filter: (event) => !isAuditEvaluationReport(event) },
    limitedSlots: "first",
  };

  protected readonly events = evaluationRunEvents;

  constructor(deps: { store: FoldProjectionStore<EvaluationRunData> }) {
    super({
      createdAtKey: "createdAt",
      updatedAtKey: "updatedAt",
      LastEventOccurredAtKey: "LastEventOccurredAt",
    });
    this.store = deps.store;
  }

  protected initState(): Omit<
    EvaluationRunData,
    "createdAt" | "updatedAt" | "LastEventOccurredAt"
  > {
    return {
      evaluationId: "",
      evaluatorId: "",
      evaluatorType: "",
      evaluatorName: null,
      traceId: null,
      isGuardrail: false,
      status: "scheduled" as const,
      score: null,
      passed: null,
      label: null,
      details: null,
      inputs: null,
      error: null,
      errorDetails: null,
      archivedAt: null,
      scheduledAt: null,
      startedAt: null,
      completedAt: null,
      costId: null,
      attempts: 0,
      lastAttemptAt: null,
      lastAttemptError: null,
      nextAttemptAt: null,
      // A run never stored mints its id in the corrected layout (#9575)
      idLayout: "v2",
      evaluatorVersion: null,
      ...resultColumnsOf({}),
    };
  }

  /** A replay hands over what the enqueue filter declines: an audit leaves the run alone. */
  override apply(state: EvaluationRunData, event: { type: string }): EvaluationRunData {
    return isAuditEvaluationReport(event) ? state : super.apply(state, event);
  }

  handleEvaluationScheduled(
    event: EvaluationScheduledEvent,
    state: EvaluationRunData,
  ): EvaluationRunData {
    return {
      ...state,
      evaluationId: event.data.evaluationId,
      evaluatorId: event.data.evaluatorId,
      evaluatorType: event.data.evaluatorType,
      evaluatorName: event.data.evaluatorName ?? null,
      traceId: event.data.traceId ?? null,
      isGuardrail: event.data.isGuardrail ?? false,
      status: "scheduled",
      // The first schedule keeps the run's partition (week of ScheduledAt) for good.
      scheduledAt: state.scheduledAt ?? event.occurredAt,
    };
  }

  handleEvaluationStarted(
    event: EvaluationStartedEvent,
    state: EvaluationRunData,
  ): EvaluationRunData {
    return {
      ...state,
      evaluationId: state.evaluationId || event.data.evaluationId,
      evaluatorId: state.evaluatorId || event.data.evaluatorId,
      evaluatorType: state.evaluatorType || event.data.evaluatorType,
      evaluatorName: state.evaluatorName ?? event.data.evaluatorName ?? null,
      traceId: state.traceId ?? event.data.traceId ?? null,
      isGuardrail: event.data.isGuardrail ?? state.isGuardrail,
      status: "in_progress",
      startedAt: event.occurredAt,
    };
  }

  handleEvaluationCompleted(
    event: EvaluationCompletedEvent,
    state: EvaluationRunData,
  ): EvaluationRunData {
    // A run is completed at most once; a completion after a reported result is the stuck-run sweep
    // racing that result, which keeps it (evaluation-stuck-run-sweep.feature).
    if (isFinishedRunStatus(state.status)) return state;
    return {
      ...state,
      evaluationId: state.evaluationId || event.data.evaluationId,
      status: event.data.status,
      // Verdicts are gated on status === "processed" (#6833) — shared with
      // the slim fold so the documented slim<->runs parity holds.
      score: deriveVerdictScore(event.data),
      passed: deriveVerdictPassed(event.data),
      label: event.data.label ?? null,
      details: keptOrRedactedDetails({
        status: event.data.status,
        details: event.data.details ?? null,
      }),
      inputs: event.data.inputs ?? null,
      error: redactedText(event.data.error ?? null),
      errorDetails: redactedText(event.data.errorDetails ?? null),
      completedAt: event.occurredAt,
      costId: event.data.costId ?? null,
      ...resultColumnsOf(event.data),
      nextAttemptAt: null,
    };
  }

  handleEvaluationReported(
    event: EvaluationReportedEvent,
    state: EvaluationRunData,
  ): EvaluationRunData {
    if (holdsLaterReport({ run: state, reportedAt: event.occurredAt })) return state;
    return {
      ...state,
      evaluationId: event.data.evaluationId,
      evaluatorId: event.data.evaluatorId,
      evaluatorType: event.data.evaluatorType,
      evaluatorName: event.data.evaluatorName ?? null,
      traceId: event.data.traceId ?? null,
      isGuardrail: event.data.isGuardrail ?? false,
      status: event.data.status,
      // Verdicts are gated on status === "processed" (#6833) — shared with
      // the slim fold so the documented slim<->runs parity holds.
      score: deriveVerdictScore(event.data),
      passed: deriveVerdictPassed(event.data),
      label: event.data.label ?? null,
      details: keptOrRedactedDetails({
        status: event.data.status,
        details: event.data.details ?? null,
      }),
      inputs: event.data.inputs ?? null,
      error: redactedText(event.data.error ?? null),
      errorDetails: redactedText(event.data.errorDetails ?? null),
      costId: event.data.costId ?? null,
      evaluatorVersion: event.data.evaluatorVersion ?? null,
      ...resultColumnsOf(event.data),
      // From the event, never the fold's clock, so a refold keeps the partition; history is
      // due at its trace, as the online run would have been (ADR-266 §7)
      scheduledAt: state.scheduledAt ?? event.occurredAt,
      startedAt: event.occurredAt,
      completedAt: event.occurredAt,
      nextAttemptAt: null,
    };
  }

  handleEvaluationAttemptFailed(
    event: EvaluationAttemptFailedEvent,
    state: EvaluationRunData,
  ): EvaluationRunData {
    // A run that already ended stays ended; its attempts are history.
    if (state.completedAt !== null) return state;
    return {
      ...state,
      evaluationId: state.evaluationId || event.data.evaluationId,
      evaluatorId: state.evaluatorId || event.data.evaluatorId,
      evaluatorType: state.evaluatorType || event.data.evaluatorType,
      evaluatorName: state.evaluatorName ?? event.data.evaluatorName ?? null,
      traceId: state.traceId ?? event.data.traceId ?? null,
      isGuardrail: event.data.isGuardrail ?? state.isGuardrail,
      status: "in_progress",
      startedAt: state.startedAt ?? event.occurredAt,
      attempts: Math.max(state.attempts ?? 0, event.data.attempt),
      lastAttemptAt: event.occurredAt,
      lastAttemptError: redactedText(event.data.error ?? null),
      nextAttemptAt: event.data.nextAttemptAt,
    };
  }
}
