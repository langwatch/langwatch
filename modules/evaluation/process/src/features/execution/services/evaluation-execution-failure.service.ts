import {
  EVALUATION_ATTEMPT_FAILED_EVENT_TYPE,
  EVALUATION_ATTEMPT_FAILED_EVENT_VERSION_LATEST,
  evaluationAttemptFailedEventDataSchema,
  evaluatorErrorTextOf,
  scrubbedErrorText,
  type EvaluationAttemptFailedEvent,
  type EvaluationProcessingEvent,
  type EvaluatorFailureCause,
  type ExecuteEvaluationCommandData,
} from "@langwatch/evaluation-contract";
import { createTenantId, EventUtils } from "@langwatch/eventing";
import { HandledError } from "@langwatch/handled-error";
import { createLogger, type Logger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import {
  BACKFILL_MAX_ATTEMPTS,
  isNotRunSkipReason,
} from "../../../rules/evaluation-backfill.rules.ts";
import {
  columnsFieldOf,
  deriveStoredThrownCause,
} from "../../../rules/evaluation-failure-cause.rules.ts";
import {
  evaluationFailureLogOf,
  isCustomerFixable,
  isRetriedLater,
  isSetupFailure,
  type EvaluationFailureLog,
} from "../../../rules/evaluation-failure-log.rules.ts";
import {
  type PlannedEvaluationRetry,
  plannedEvaluationRetryOf,
} from "../../../rules/evaluation-retry-window.rules.ts";
import type { EvaluationCommandDispatcherService } from "../../../services/evaluation-command-dispatcher.service.ts";
import type { EvaluationErasedTraceService } from "../../../services/evaluation-erased-trace.service.ts";
import type { EvaluationReportedEventService } from "../../../services/evaluation-reported-event.service.ts";
import type { PreparedEvaluation } from "./evaluation-execution-preparation.service.ts";
import type { EvaluationResultColumnsService } from "./evaluation-result-columns.service.ts";

const defaultLogger = createLogger("langwatch:evaluation-processing:execute-evaluation");

/** What became of a backfilled trace whose run threw. */
type BackfilledFailure =
  | Readonly<{ kind: "retried" }>
  | Readonly<{ kind: "recorded"; events: EvaluationProcessingEvent[] }>;

interface FailureDeps {
  reportedEvents: Pick<EvaluationReportedEventService, "emit">;
  erasedTraces: Pick<EvaluationErasedTraceService, "isErased">;
  retries: Pick<EvaluationCommandDispatcherService, "retryEvaluation">;
  retryWindowMs: number;
  /** The result columns an online run records; absent, runs record none. */
  resultColumns?: Pick<EvaluationResultColumnsService, "forOnlineRun">;
  logger: Pick<Logger, "info" | "warn" | "error">;
}

/** What a run that threw becomes: another attempt later, or a recorded skip or error. */
export class EvaluationExecutionFailureService {
  static create(
    input: Omit<FailureDeps, "logger"> & Partial<Pick<FailureDeps, "logger">>,
  ): EvaluationExecutionFailureService {
    return new EvaluationExecutionFailureService({ logger: defaultLogger, ...input });
  }

  private constructor(private readonly deps: FailureDeps) {}

  /** A failed judge call: retried later, left to its queue group, or recorded as the result. */
  async handle({
    data,
    error,
    evaluatorVersion,
    engine,
  }: {
    data: ExecuteEvaluationCommandData;
    error: unknown;
    evaluatorVersion: number | null;
    engine: PreparedEvaluation["engine"];
  }): Promise<EvaluationProcessingEvent[]> {
    if (HandledError.isHandled(error) && error.retryable) {
      if (!isRetriedLater(error)) throw error;
      const failure = evaluationFailureLogOf({ data, error, engine });
      const cause = deriveStoredThrownCause({ error, engine, evaluatorType: data.evaluatorType });
      const retry = plannedEvaluationRetryOf({
        data,
        askedRetryAfterMs: error.meta.retryAfterMs,
        backsOff: error.meta.retryBacksOff !== false,
        now: nowInstant().epochMilliseconds,
        windowMs: this.deps.retryWindowMs,
      });
      if (retry.inWindow) return this.retryLater({ data, error, retry, failure, cause });
    }
    return this.recordFailure({ data, error, evaluatorVersion, engine });
  }

  /**
   * A backfilled trace's failure that a live run leaves to its queue group, where it would hold
   * the traces behind it: sent again as a job of its own, and recorded as failed in the end.
   */
  async handleBackfilled({
    data,
    error,
  }: {
    data: ExecuteEvaluationCommandData;
    error: unknown;
  }): Promise<BackfilledFailure> {
    const retry = plannedEvaluationRetryOf({
      data,
      askedRetryAfterMs: undefined,
      now: nowInstant().epochMilliseconds,
      windowMs: this.deps.retryWindowMs,
    });
    if (!retry.inWindow || retry.attempt >= BACKFILL_MAX_ATTEMPTS) {
      const events = await this.recordFailure({
        data,
        error,
        evaluatorVersion: null,
        engine: null,
      });
      return { kind: "recorded", events };
    }
    const failure = evaluationFailureLogOf({ data, error, engine: null });
    this.deps.logger.warn(
      { ...failure, attempt: retry.attempt, nextAttemptAt: retry.nextAttemptAt },
      "A backfilled trace could not be judged; it is tried again",
    );
    await this.deps.retries.retryEvaluation({
      data: { ...data, attempt: retry.attempt + 1, firstAttemptAt: retry.firstAttemptAt },
      delayMs: retry.delayMs,
    });
    return { kind: "retried" };
  }

  /** The failure as the run's result: a skip when the customer can fix it, else an error. */
  private async recordFailure({
    data,
    error,
    evaluatorVersion,
    engine,
  }: {
    data: ExecuteEvaluationCommandData;
    error: unknown;
    evaluatorVersion: number | null;
    engine: PreparedEvaluation["engine"];
  }): Promise<EvaluationProcessingEvent[]> {
    const failure = evaluationFailureLogOf({ data, error, engine });
    const message = error instanceof Error ? error.message : String(error);
    const cause = deriveStoredThrownCause({ error, engine, evaluatorType: data.evaluatorType });
    const columns = await this.deps.resultColumns?.forOnlineRun({
      projectId: data.tenantId,
      evaluatorType: data.evaluatorType,
      engine,
      threadId: data.threadId,
      judged: false,
      isBackfill: !!data.backfill,
    });
    if (isCustomerFixable(error) && !isSetupFailure(error)) {
      this.deps.logger.info(
        { ...error.meta, ...failure },
        "Customer-fixable evaluator failure — skipping evaluation",
      );

      return this.deps.reportedEvents.emit(data, {
        status: "skipped",
        details: error.message,
        evaluatorVersion,
        ...columnsFieldOf({ columns, reason: isNotRunSkipReason(error.code) ? error.code : cause }),
      });
    }

    if (HandledError.isHandled(error) && isSetupFailure(error)) {
      this.deps.logger.info(
        { ...error.meta, ...failure },
        "The project's setup refused the evaluation",
      );
    } else {
      this.deps.logger.error(failure, "Evaluation execution failed");
    }

    // The stack names our own files: the log line keeps it, the stored run keeps the message.
    return this.deps.reportedEvents.emit(data, {
      status: "error",
      error: message,
      errorDetails: scrubbedErrorText(message),
      evaluatorVersion,
      ...columnsFieldOf({ columns, reason: cause }),
    });
  }

  /** Sends the next attempt, delayed, and records this one as failed; no result yet. */
  private async retryLater({
    data,
    error,
    retry,
    failure,
    cause,
  }: {
    data: ExecuteEvaluationCommandData;
    error: HandledError;
    retry: PlannedEvaluationRetry;
    failure: EvaluationFailureLog;
    cause: EvaluatorFailureCause | undefined;
  }): Promise<EvaluationProcessingEvent[]> {
    if (await this.deps.erasedTraces.isErased(data)) return [];
    this.deps.logger.warn(
      { ...failure, attempt: retry.attempt, nextAttemptAt: retry.nextAttemptAt },
      "The evaluator could not answer; the evaluation is retried",
    );
    await this.deps.retries.retryEvaluation({
      data: { ...data, attempt: retry.attempt + 1, firstAttemptAt: retry.firstAttemptAt },
      delayMs: retry.delayMs,
    });

    const event = EventUtils.createEvent<EvaluationAttemptFailedEvent>({
      aggregateType: "evaluation",
      aggregateId: data.evaluationId,
      tenantId: createTenantId(data.tenantId),
      type: EVALUATION_ATTEMPT_FAILED_EVENT_TYPE,
      version: EVALUATION_ATTEMPT_FAILED_EVENT_VERSION_LATEST,
      data: evaluationAttemptFailedEventDataSchema.parse({
        evaluationId: data.evaluationId,
        evaluatorId: data.evaluatorId,
        evaluatorType: data.evaluatorType,
        evaluatorName: data.evaluatorName,
        traceId: data.traceId,
        isGuardrail: data.isGuardrail,
        attempt: retry.attempt,
        error: evaluatorErrorTextOf(error.message, { cause }),
        nextAttemptAt: retry.nextAttemptAt,
      }),
      idempotencyKey: `${data.tenantId}:${data.evaluationId}:attempt_failed:${retry.attempt}`,
    });
    return [event];
  }
}
