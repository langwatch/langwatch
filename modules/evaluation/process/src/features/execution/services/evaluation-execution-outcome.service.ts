import {
  parseEvaluatorFailureCause,
  type EvaluationExecutionResult,
  type EvaluationProcessingEvent,
  type ExecuteEvaluationCommand,
  type ExecuteEvaluationCommandData,
  deriveVerdictPassed,
  deriveVerdictScore,
  isEvaluationReportedEvent,
  paidBeforeFailureOf,
} from "@langwatch/evaluation-contract";
import { isLlmJudgeEvaluator } from "@langwatch/evaluator-contract";
import { nowInstant } from "@langwatch/time";

import { BACKFILL_ENDED_SKIP } from "../../../rules/evaluation-backfill.rules.ts";
import { callFreeExecutionResultOf } from "../../../rules/evaluation-call-free.rules.ts";
import { judgedInputsOf } from "../../../rules/evaluation-dependent.rules.ts";
import { resultColumnsFieldOf } from "../../../rules/evaluation-failure-cause.rules.ts";
import { failOnApplied } from "../../../rules/evaluation-llm-judge.rules.ts";
import {
  promptCacheTtlOf,
  stableVariablesOf,
} from "../../../rules/evaluation-prompt-cache.rules.ts";
import { isCountedMonitorRun } from "../../../rules/monitor-error-rate.rules.ts";
import {
  budgetStopSkipOf,
  onlineEvaluationSpendReferenceOf,
  runCallsNoModel,
  spendDayOf,
} from "../../../rules/online-evaluation-budget.rules.ts";
import {
  type EvaluationReportedEventService,
  type EvaluationReportedResult,
} from "../../../services/evaluation-reported-event.service.ts";
import type { EvaluationBackfillProgressService } from "../../backfill/services/evaluation-backfill-progress.service.ts";
import type { MonitorErrorRateService } from "../../monitors/services/monitor-error-rate.service.ts";
import type { EvaluationExecutionFailureService } from "./evaluation-execution-failure.service.ts";
import type { PreparedEvaluation } from "./evaluation-execution-preparation.service.ts";
import type { EvaluationExecutionReceiptService } from "./evaluation-execution-receipt.service.ts";
import type { EvaluationMonitorPromptCache } from "./evaluation-monitor-judgments.service.ts";
import type { EvaluationResultColumnsService } from "./evaluation-result-columns.service.ts";
import type { EvaluationRetiredEvaluatorService } from "./evaluation-retired-evaluator.service.ts";
import type { OnlineEvaluationBudgetService } from "./online-evaluation-budget.service.ts";

/** The saved evaluator a run reads: its workflow, its code, or the check a judge came from. */
function savedEvaluatorOf({
  evaluatorType,
  evaluatorVersion,
  monitor: { evaluator },
}: PreparedEvaluation): Pick<
  ExecuteEvaluationCommand,
  "workflowId" | "evaluatorId" | "evaluatorVersion"
> {
  if (evaluator?.type === "code") return { evaluatorVersion };
  if (evaluator?.type === "workflow") {
    return { workflowId: evaluator.workflowId, evaluatorId: evaluator.id, evaluatorVersion };
  }
  return evaluator && isLlmJudgeEvaluator(evaluatorType)
    ? { evaluatorId: evaluator.id, evaluatorVersion }
    : {};
}

export class EvaluationExecutionOutcomeService {
  static create(input: {
    executionReceipt: Pick<EvaluationExecutionReceiptService, "execute">;
    reportedEvents: EvaluationReportedEventService;
    failures: Pick<EvaluationExecutionFailureService, "handle">;
    /** The model a run asks, whose provider's budgets are asked first. */
    retiredJudges: Pick<EvaluationRetiredEvaluatorService, "askedModelOf">;
    /** Counts the settled run toward its monitor's error rate; absent where nothing counts. */
    monitorErrorRates?: Pick<MonitorErrorRateService, "observe" | "runsLastHour">;
    /** The result columns an online run records; absent, runs record none. */
    resultColumns?: Pick<EvaluationResultColumnsService, "forOnlineRun">;
    /** Asked before a judge call, for the daily cap and budgets (ADR-275); absent, no limit. */
    budgets?: Pick<OnlineEvaluationBudgetService, "check">;
    /** Asked instead of them for a backfilled trace (ADR-277). */
    backfills?: Pick<EvaluationBackfillProgressService, "affords" | "addUnrecordedSpend">;
  }): EvaluationExecutionOutcomeService {
    return new EvaluationExecutionOutcomeService(input);
  }

  private constructor(
    private readonly deps: {
      executionReceipt: Pick<EvaluationExecutionReceiptService, "execute">;
      reportedEvents: EvaluationReportedEventService;
      failures: Pick<EvaluationExecutionFailureService, "handle">;
      retiredJudges: Pick<EvaluationRetiredEvaluatorService, "askedModelOf">;
      monitorErrorRates?: Pick<MonitorErrorRateService, "observe" | "runsLastHour">;
      resultColumns?: Pick<EvaluationResultColumnsService, "forOnlineRun">;
      budgets?: Pick<OnlineEvaluationBudgetService, "check">;
      backfills?: Pick<EvaluationBackfillProgressService, "affords" | "addUnrecordedSpend">;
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
      return this.deps.failures.handle({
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
      cause: parseEvaluatorFailureCause(reason),
    });
  }

  private async executePrepared(
    data: ExecuteEvaluationCommandData,
    prepared: PreparedEvaluation,
  ): Promise<EvaluationProcessingEvent[]> {
    const { engine, variables, settings, selectedVariables } = prepared;
    const callsModel = !runCallsNoModel(prepared);
    // A backfill, or a version the monitor no longer runs, says nothing of the live evaluation.
    if (!callsModel && !data.backfill && !prepared.isHistorical) {
      await this.deps.budgets?.check({ data, monitor: prepared.monitor, callsModel });
    }
    const callFree = callFreeExecutionResultOf({
      data,
      engine,
      variables,
      settings,
      selectedVariables,
    });
    if (callFree.kind === "answered") {
      return this.report({ data, prepared, result: callFree.result, costId: null });
    }
    const judge = callsModel
      ? await this.deps.retiredJudges.askedModelOf({
          projectId: data.tenantId,
          evaluatorType: prepared.evaluatorType,
          evaluatorId: prepared.monitor.evaluatorId,
          evaluatorVersion: prepared.evaluatorVersion,
          settings,
        })
      : {};
    const isAfforded = (await this.deps.backfills?.affords({ data, model: judge.model })) ?? true;
    if (!isAfforded) {
      return this.dropBackfilled({ data, prepared });
    }
    const asksNoBudget = !!data.backfill || !callsModel;
    const budget = asksNoBudget
      ? undefined
      : await this.deps.budgets?.check({
          data,
          monitor: prepared.monitor,
          ...judge,
          ...(prepared.isHistorical ? { isHistorical: true } : {}),
        });
    if (budget?.kind === "stopped") {
      return this.reportStopped({ data, prepared, skip: budgetStopSkipOf(budget.stop) });
    }
    const promptCache = await this.promptCacheOf({ data, prepared });
    const execution = await this.deps.executionReceipt
      .execute(this.receiptRequest({ data, prepared, promptCache }))
      .catch(async (error: unknown) => {
        const { cost } = paidBeforeFailureOf(error);
        await this.deps.backfills?.addUnrecordedSpend({ data, cost });
        throw error;
      });
    // Every engine's answer reads the judge's failing answers the same way (ADR-238).
    const result = failOnApplied({ engine: prepared.engine, result: execution.result });
    // A trace that cannot be evaluated records no run: bulk re-evaluations would
    // otherwise write one verdictless row per monitor and trace (#6835). An
    // evaluator's own skip is an answer, so it records a skipped run.
    if (result.notEvaluatable) return [];
    return this.reportJudged({ data, prepared, result, costId: execution.costId });
  }

  /** The judge is paid by now: a result that is not recorded still counts toward its backfill. */
  private async reportJudged(input: {
    data: ExecuteEvaluationCommandData;
    prepared: PreparedEvaluation;
    result: EvaluationExecutionResult;
    costId: string | null;
  }): Promise<EvaluationProcessingEvent[]> {
    const spend = { data: input.data, cost: input.result.cost };
    try {
      const events = await this.report(input);
      // A trace deleted while it was judged records no result.
      if (events.length === 0) await this.deps.backfills?.addUnrecordedSpend(spend);
      return events;
    } catch (error) {
      await this.deps.backfills?.addUnrecordedSpend(spend);
      throw error;
    }
  }

  /** A first attempt recorded nothing yet; a retried one would wait for ever, so it ends. */
  private async dropBackfilled({
    data,
    prepared,
  }: {
    data: ExecuteEvaluationCommandData;
    prepared: PreparedEvaluation;
  }): Promise<EvaluationProcessingEvent[]> {
    if ((data.attempt ?? 1) <= 1) return [];
    return this.reportStopped({ data, prepared, skip: BACKFILL_ENDED_SKIP });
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
      judgedOn: result.judgedOn,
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
      ...resultColumnsFieldOf({ columns, result, error: resultError }),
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
    promptCache,
  }: {
    data: ExecuteEvaluationCommandData;
    prepared: PreparedEvaluation;
    promptCache: EvaluationMonitorPromptCache | undefined;
  }): Parameters<EvaluationExecutionReceiptService["execute"]>[0] {
    const operationKey = `${data.tenantId}:${data.evaluationId}:execution`;
    return {
      tenantId: data.tenantId,
      evaluationId: data.evaluationId,
      operationKey,
      attempt: data.attempt ?? 1,
      command: {
        projectId: data.tenantId,
        traceId: data.traceId,
        evaluatorType: prepared.evaluatorType,
        settings: prepared.savedSettings ?? prepared.settings ?? null,
        mappings: prepared.monitor.mappings ?? null,
        level: prepared.monitor.level === "thread" ? "thread" : "trace",
        ...savedEvaluatorOf(prepared),
        idempotencyKey: operationKey,
        ...judgedInputsOf({ variables: prepared.variables, dependency: data.dependency }),
        monitor: {
          id: prepared.monitor.id,
          isGuardrail: !!data.isGuardrail,
          engine: prepared.engine,
          ...(prepared.monitor.evaluator?.engine ? {} : { isEngineDerived: true }),
          ...(promptCache ? { promptCache } : {}),
          queued: true,
        },
        onlineEvaluation: onlineEvaluationSpendReferenceOf({ monitor: prepared.monitor, data }),
      },
      cost: {
        isGuardrail: !!data.isGuardrail,
        evaluatorName: data.evaluatorName ?? prepared.evaluatorType,
        evaluatorId: data.evaluatorId,
        traceId: data.traceId,
        // A cost row without a day counts toward no daily cap.
        ...(data.backfill ? {} : { capDay: spendDayOf(nowInstant().epochMilliseconds).day }),
      },
    };
  }

  /** A run stopped by its cap or a budget is a reported skip, so the trace says why. */
  private async reportStopped({
    data,
    prepared,
    skip,
  }: {
    data: ExecuteEvaluationCommandData;
    prepared: PreparedEvaluation;
    skip: ReturnType<typeof budgetStopSkipOf>;
  }): Promise<EvaluationProcessingEvent[]> {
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
        details: skip.details,
        evaluatorVersion: prepared.evaluatorVersion,
        columns: { ...columns, reason: skip.reason },
      },
    );
  }
}
