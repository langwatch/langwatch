import {
  EVALUATION_ATTEMPT_FAILED_EVENT_TYPE,
  EVALUATION_ATTEMPT_FAILED_EVENT_VERSION_LATEST,
  evaluationAttemptFailedEventDataSchema,
  evaluatorErrorTextOf,
  scrubbedErrorText,
  type EvaluationAttemptFailedEvent,
  type EvaluationExecutionResult,
  type EvaluationProcessingEvent,
  type ExecuteEvaluationCommandData,
  deriveVerdictPassed,
  deriveVerdictScore,
  isEvaluationReportedEvent,
} from "@langwatch/evaluation-contract";
import { createTenantId, EventUtils } from "@langwatch/eventing";
import { HandledError } from "@langwatch/handled-error";
import { createLogger, type Logger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import { callFreeExecutionResultOf } from "../../../rules/evaluation-call-free.rules.ts";
import { DAILY_CAP_SKIP, dailyCapDayOf } from "../../../rules/evaluation-daily-cap.rules.ts";
import { judgedInputsOf } from "../../../rules/evaluation-dependent.rules.ts";
import {
  evaluationFailureLogOf,
  isSetupFailure,
  scrubbedStackOf,
  type EvaluationFailureLog,
} from "../../../rules/evaluation-failure-log.rules.ts";
import { failOnApplied } from "../../../rules/evaluation-llm-judge.rules.ts";
import {
  promptCacheTtlOf,
  stableVariablesOf,
} from "../../../rules/evaluation-prompt-cache.rules.ts";
import {
  evaluationRetryDelayMs,
  isWithinEvaluationRetryWindow,
} from "../../../rules/evaluation-retry-window.rules.ts";
import { isCountedMonitorRun } from "../../../rules/monitor-error-rate.rules.ts";
import type { EvaluationCommandDispatcherService } from "../../../services/evaluation-command-dispatcher.service.ts";
import type { EvaluationErasedTraceService } from "../../../services/evaluation-erased-trace.service.ts";
import {
  type EvaluationReportedEventService,
  type EvaluationReportedResult,
} from "../../../services/evaluation-reported-event.service.ts";
import type { EvaluationBatchResultsService } from "../../batch/services/evaluation-batch-results.service.ts";
import type { MonitorErrorRateService } from "../../monitors/services/monitor-error-rate.service.ts";
import type { DailyCapHold, EvaluationDailyCapService } from "./evaluation-daily-cap.service.ts";
import type { PreparedEvaluation } from "./evaluation-execution-preparation.service.ts";
import type { EvaluationExecutionReceiptService } from "./evaluation-execution-receipt.service.ts";
import type { EvaluationMonitorPromptCache } from "./evaluation-monitor-judgments.service.ts";
import type { EvaluationResultColumnsService } from "./evaluation-result-columns.service.ts";

const defaultLogger = createLogger("langwatch:evaluation-processing:execute-evaluation");

type OutcomeLogger = Pick<Logger, "info" | "warn" | "error">;

/** The next attempt of an evaluation whose evaluator service was not up. */
type PlannedRetry = {
  attempt: number;
  firstAttemptAt: number;
  delayMs: number;
  nextAttemptAt: number;
};

/**
 * A refusal that a later attempt clears: an evaluator service or judge provider that is not up,
 * or a run key whose grants the authz projection has not landed yet.
 */
function isRetriedLater(error: HandledError): boolean {
  if (!error.retryable) return false;
  return error.code === "evaluator_execution_error" || error.code === "authz_grant_not_confirmed";
}

function isCustomerFixable(error: unknown): error is HandledError {
  return HandledError.isHandled(error) && error.fault === "customer" && !error.retryable;
}

export class EvaluationExecutionOutcomeService {
  static create(input: {
    executionReceipt: Pick<EvaluationExecutionReceiptService, "execute">;
    reportedEvents: EvaluationReportedEventService;
    erasedTraces: Pick<EvaluationErasedTraceService, "isErased">;
    retries: Pick<EvaluationCommandDispatcherService, "retryEvaluation">;
    retryWindowMs: number;
    /** Counts the settled run toward its monitor's error rate; absent where nothing counts. */
    monitorErrorRates?: Pick<MonitorErrorRateService, "observe" | "runsLastHour">;
    /** The result columns an online run records; absent, runs record none. */
    resultColumns?: Pick<EvaluationResultColumnsService, "forOnlineRun">;
    /** Holds part of a monitor's daily cap around its judge call (ADR-241); absent, no cap. */
    dailyCap?: Pick<EvaluationDailyCapService, "hold" | "settle" | "release">;
    /** Counts a batch item's outcome toward its window (ADR-261); absent, none counts. */
    batches?: Pick<EvaluationBatchResultsService, "observe">;
    logger?: OutcomeLogger;
  }): EvaluationExecutionOutcomeService {
    return new EvaluationExecutionOutcomeService({ logger: defaultLogger, ...input });
  }

  private constructor(
    private readonly deps: {
      executionReceipt: Pick<EvaluationExecutionReceiptService, "execute">;
      reportedEvents: EvaluationReportedEventService;
      erasedTraces: Pick<EvaluationErasedTraceService, "isErased">;
      retries: Pick<EvaluationCommandDispatcherService, "retryEvaluation">;
      retryWindowMs: number;
      monitorErrorRates?: Pick<MonitorErrorRateService, "observe" | "runsLastHour">;
      resultColumns?: Pick<EvaluationResultColumnsService, "forOnlineRun">;
      dailyCap?: Pick<EvaluationDailyCapService, "hold" | "settle" | "release">;
      batches?: Pick<EvaluationBatchResultsService, "observe">;
      logger: OutcomeLogger;
    },
  ) {}

  async execute(
    data: ExecuteEvaluationCommandData,
    prepared: PreparedEvaluation,
  ): Promise<EvaluationProcessingEvent[]> {
    const events = await this.settle(data, prepared);
    await this.observeMonitorRun({ data, prepared, events });
    return events;
  }

  private async settle(
    data: ExecuteEvaluationCommandData,
    prepared: PreparedEvaluation,
  ): Promise<EvaluationProcessingEvent[]> {
    try {
      return await this.executePrepared(data, prepared);
    } catch (error) {
      return this.handleFailure({
        data: { ...data, evaluatorType: prepared.evaluatorType },
        error,
        evaluatorVersion: prepared.evaluatorVersion,
        engine: prepared.engine,
      });
    }
  }

  /** The reported outcome counts toward the monitor's error rate; a retry reports none yet. */
  private async observeMonitorRun({
    data,
    prepared,
    events,
  }: {
    data: ExecuteEvaluationCommandData;
    prepared: PreparedEvaluation;
    events: EvaluationProcessingEvent[];
  }): Promise<void> {
    const reported = events.find(isEvaluationReportedEvent);
    // A version the monitor no longer runs cannot pause the revision that replaced it.
    if (!reported) return;
    const { status, error, reason } = reported.data;
    await this.deps.batches?.observe({ data, monitorId: prepared.monitor.id, status, reason });
    // Old traces say nothing about the live evaluation, so a backfill never pauses it (ADR-277).
    if (!this.deps.monitorErrorRates || prepared.isHistorical || data.backfill) return;
    await this.deps.monitorErrorRates.observe({
      projectId: data.tenantId,
      monitorId: prepared.monitor.id,
      monitorRevision: prepared.monitor.updatedAt.getTime(),
      executionMode: prepared.monitor.executionMode,
      isGuardrail: !!data.isGuardrail,
      outcome: status,
      error,
    });
  }

  private async executePrepared(
    data: ExecuteEvaluationCommandData,
    prepared: PreparedEvaluation,
  ): Promise<EvaluationProcessingEvent[]> {
    const { engine, variables } = prepared;
    const callFree = callFreeExecutionResultOf({ data, engine, variables });
    if (callFree.kind === "answered") {
      return this.report({ data, prepared, result: callFree.result, costId: null });
    }
    const operationKey = `${data.tenantId}:${data.evaluationId}:execution`;
    const hold = await this.holdFor({ data, prepared, operationKey });
    if (hold.kind === "capped") return this.reportCapped(data, prepared);
    const promptCache = await this.promptCacheOf({ data, prepared });
    const execution = await this.withinHold(hold, () =>
      this.deps.executionReceipt.execute(
        this.receiptRequest({ data, prepared, operationKey, hold, promptCache }),
      ),
    );
    const { costId } = execution;
    // Every engine's answer reads the judge's failing answers the same way (ADR-238).
    const result = failOnApplied({ engine: prepared.engine, result: execution.result });
    // A trace that cannot be evaluated records no run: bulk re-evaluations would
    // otherwise write one verdictless row per monitor and trace (#6835). An
    // evaluator's own skip is an answer, so it records a skipped run.
    if (result.notEvaluatable) return [];
    return this.report({ data, prepared, result, costId });
  }

  /** Part of the monitor's daily cap; a backfill has its own amount and takes none of it. */
  private async holdFor({
    data,
    prepared,
    operationKey,
  }: {
    data: ExecuteEvaluationCommandData;
    prepared: PreparedEvaluation;
    operationKey: string;
  }): Promise<DailyCapHold> {
    const { day } = dailyCapDayOf(nowInstant().epochMilliseconds);
    const uncapped = { kind: "uncapped", day } as const;
    if (data.backfill || !this.deps.dailyCap) return uncapped;
    return this.deps.dailyCap.hold({
      data,
      monitor: prepared.monitor,
      spendId: `evaluation-cost:${operationKey}`,
    });
  }

  /** The run's answer as its reported event, with the result columns an online run records. */
  private async report({
    data,
    prepared,
    result,
    costId,
  }: {
    data: ExecuteEvaluationCommandData;
    prepared: PreparedEvaluation;
    result: EvaluationExecutionResult;
    costId: string | null;
  }): Promise<EvaluationProcessingEvent[]> {
    const score = deriveVerdictScore(result) ?? void 0;
    const passed = deriveVerdictPassed(result) ?? void 0;
    const label = result.status === "processed" ? result.label : void 0;
    const details = result.status === "error" ? void 0 : result.details;
    const resultError =
      result.status === "error"
        ? (result.error ?? result.details ?? "Evaluator failed")
        : result.error;
    const columns = await this.deps.resultColumns?.forOnlineRun({
      projectId: data.tenantId,
      evaluatorType: prepared.evaluatorType,
      engine: prepared.engine,
      threadId: data.threadId ?? result.evaluationThreadId,
      judged: result.status === "processed",
      isBackfill: !!data.backfill,
      cost: result.cost,
      judgeTokens: result.judgeTokens,
      // A reason code is read only on a fail, after the failing answers decided it (ADR-240).
      reason: passed === false ? result.reason : undefined,
    });
    const reported: EvaluationReportedResult = {
      status: result.status,
      score,
      passed,
      label,
      details,
      error: resultError,
      errorDetails: result.errorDetails ?? null,
      inputs: result.inputs ?? null,
      costId,
      evaluatorVersion: prepared.evaluatorVersion,
      ...(columns ? { columns } : {}),
    };

    return this.deps.reportedEvents.emit(
      { ...data, evaluatorType: prepared.evaluatorType },
      reported,
    );
  }

  /**
   * An LLM judge's automatic prompt cache (ADR-249): the variables that repeat across traces go
   * ahead of the rest, and the marker lasts as long as the monitor's last hour of runs earns.
   */
  private async promptCacheOf({
    data,
    prepared,
  }: {
    data: ExecuteEvaluationCommandData;
    prepared: PreparedEvaluation;
  }): Promise<EvaluationMonitorPromptCache | undefined> {
    if (prepared.engine?.kind !== "llm_judge") return undefined;
    const stableVariables = stableVariablesOf(prepared.monitor.matchPlan);
    // Only counted runs have a rate; the rest never earn a marker, so the store is not read.
    const counted = isCountedMonitorRun({
      executionMode: prepared.monitor.executionMode,
      isGuardrail: !!data.isGuardrail,
    });
    if (!counted) return { stableVariables };
    const runsLastHour =
      (await this.deps.monitorErrorRates?.runsLastHour({
        projectId: data.tenantId,
        monitorId: prepared.monitor.id,
        monitorRevision: prepared.monitor.updatedAt.getTime(),
      })) ?? 0;
    const ttl = promptCacheTtlOf({ runsLastHour });
    return {
      stableVariables,
      ...(ttl === "none" ? {} : { ttl }),
    };
  }

  /** What the receipt runs once: the judge call and its cost row, keyed by the operation. */
  private receiptRequest({
    data,
    prepared,
    operationKey,
    hold,
    promptCache,
  }: {
    data: ExecuteEvaluationCommandData;
    prepared: PreparedEvaluation;
    operationKey: string;
    hold: Exclude<DailyCapHold, { kind: "capped" }>;
    promptCache: EvaluationMonitorPromptCache | undefined;
  }): Parameters<EvaluationExecutionReceiptService["execute"]>[0] {
    return {
      tenantId: data.tenantId,
      evaluationId: data.evaluationId,
      operationKey,
      command: {
        projectId: data.tenantId,
        traceId: data.traceId,
        evaluatorType: prepared.evaluatorType,
        settings: prepared.settings ?? null,
        mappings: prepared.monitor.mappings ?? null,
        level: prepared.monitor.level === "thread" ? "thread" : "trace",
        workflowId:
          prepared.monitor.evaluator?.type === "workflow"
            ? prepared.monitor.evaluator.workflowId
            : undefined,
        evaluatorId:
          prepared.monitor.evaluator?.type === "workflow"
            ? prepared.monitor.evaluator.id
            : undefined,
        evaluatorVersion:
          prepared.monitor.evaluator?.type === "code" ||
          prepared.monitor.evaluator?.type === "workflow"
            ? prepared.evaluatorVersion
            : undefined,
        idempotencyKey: operationKey,
        ...judgedInputsOf({ variables: prepared.variables, dependency: data.dependency }),
        monitor: {
          id: prepared.monitor.id,
          isGuardrail: !!data.isGuardrail,
          engine: prepared.engine,
          ...(promptCache ? { promptCache } : {}),
          queued: true,
        },
      },
      cost: {
        isGuardrail: !!data.isGuardrail,
        evaluatorName: data.evaluatorName ?? prepared.evaluatorType,
        evaluatorId: data.evaluatorId,
        traceId: data.traceId,
        // A cost row without a day counts toward no daily cap.
        ...(data.backfill ? {} : { capDay: hold.kind === "held" ? hold.key.day : hold.day }),
      },
    };
  }

  /** Runs the judge inside its hold: a failed call drops the hold, a settled one counts it. */
  private async withinHold<
    T extends { result: { cost?: { amount: number } | undefined }; costId: string | null },
  >(hold: DailyCapHold, run: () => Promise<T>): Promise<T> {
    let execution: T;
    try {
      execution = await run();
    } catch (error) {
      await this.deps.dailyCap?.release(hold);
      throw error;
    }
    await this.deps.dailyCap?.settle({ hold, costUsd: execution.result.cost?.amount });
    return execution;
  }

  /** A run past its monitor's daily cap is a reported skip, so the trace says why. */
  private async reportCapped(
    data: ExecuteEvaluationCommandData,
    prepared: PreparedEvaluation,
  ): Promise<EvaluationProcessingEvent[]> {
    const columns = await this.deps.resultColumns?.forOnlineRun({
      projectId: data.tenantId,
      evaluatorType: prepared.evaluatorType,
      engine: prepared.engine,
      threadId: data.threadId,
      judged: false,
      isBackfill: !!data.backfill,
    });
    return this.deps.reportedEvents.emit(
      { ...data, evaluatorType: prepared.evaluatorType },
      {
        status: "skipped",
        details: DAILY_CAP_SKIP.details,
        evaluatorVersion: prepared.evaluatorVersion,
        columns: { ...columns, reason: DAILY_CAP_SKIP.reason },
      },
    );
  }

  private async handleFailure({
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
    if (HandledError.isHandled(error) && error.retryable) {
      if (!isRetriedLater(error)) throw error;
      const retry = this.planRetry({ data, error });
      if (retry) return this.retryLater({ data, error, retry, failure });
    }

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
        ...(columns ? { columns } : {}),
      });
    }

    const message = error instanceof Error ? error.message : String(error);
    if (HandledError.isHandled(error) && isSetupFailure(error)) {
      this.deps.logger.info(
        { ...error.meta, ...failure },
        "The project's setup refused the evaluation",
      );
    } else {
      this.deps.logger.error(
        { ...failure, ...scrubbedStackOf(error) },
        "Evaluation execution failed",
      );
    }

    // The stack names our own files: the log line keeps it, the stored run keeps the message.
    return this.deps.reportedEvents.emit(data, {
      status: "error",
      error: message,
      errorDetails: scrubbedErrorText(message),
      evaluatorVersion,
      ...(columns ? { columns } : {}),
    });
  }

  /** The next attempt, unless it would start after the retry window, measured from the first. */
  private planRetry({
    data,
    error,
  }: {
    data: ExecuteEvaluationCommandData;
    error: HandledError;
  }): PlannedRetry | undefined {
    const attempt = data.attempt ?? 1;
    const asked = error.meta.retryAfterMs;
    const retryAfterMs = typeof asked === "number" && asked > 0 ? asked : undefined;
    const delayMs = evaluationRetryDelayMs({ attempt, retryAfterMs });
    const now = nowInstant().epochMilliseconds;
    const nextAttemptAt = now + delayMs;
    // A retry the previous release queued names no first attempt, so it keeps that window.
    const firstAttemptAt = attempt === 1 ? now : (data.firstAttemptAt ?? data.occurredAt);
    const inWindow = isWithinEvaluationRetryWindow({
      firstAttemptAt,
      now: nextAttemptAt,
      windowMs: this.deps.retryWindowMs,
    });
    return inWindow ? { attempt, firstAttemptAt, delayMs, nextAttemptAt } : undefined;
  }

  /** Sends the next attempt, delayed, and records this one as failed; no result yet. */
  private async retryLater({
    data,
    error,
    retry,
    failure,
  }: {
    data: ExecuteEvaluationCommandData;
    error: HandledError;
    retry: PlannedRetry;
    failure: EvaluationFailureLog;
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
        error: evaluatorErrorTextOf(error.message),
        nextAttemptAt: retry.nextAttemptAt,
      }),
      idempotencyKey: `${data.tenantId}:${data.evaluationId}:attempt_failed:${retry.attempt}`,
    });
    return [event];
  }
}
