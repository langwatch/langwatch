import type {
  ExecuteEvaluationCommandData,
  EvaluationProcessingEvent,
} from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { Command } from "@langwatch/eventing";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import type { TraceApi } from "@langwatch/trace-contract";

import { BACKFILL_ENDED_SKIP } from "../../../rules/evaluation-backfill.rules.ts";
import type { ResolvedEvaluatorVersion } from "../../../rules/evaluation-resolved-version.rules.ts";
import type { EvaluationCommandDispatcherService } from "../../../services/evaluation-command-dispatcher.service.ts";
import { EvaluationErasedTraceService } from "../../../services/evaluation-erased-trace.service.ts";
import { EvaluationReportedEventService } from "../../../services/evaluation-reported-event.service.ts";
import type { EvaluationBackfillProgressService } from "../../backfill/services/evaluation-backfill-progress.service.ts";
import type { EvaluationDependentPresenceService } from "../../dependent/services/evaluation-dependent-presence.service.ts";
import type { AzureSafetyCredentialsService } from "../../evaluators/services/azure-safety-credentials.service.ts";
import type { MonitorErrorRateService } from "../../monitors/services/monitor-error-rate.service.ts";
import type { EvaluationConfirmedOrganizationService } from "./evaluation-confirmed-organization.service.ts";
import { EvaluationExecutionFailureService } from "./evaluation-execution-failure.service.ts";
import { EvaluationExecutionOutcomeService } from "./evaluation-execution-outcome.service.ts";
import {
  EvaluationExecutionPreparationService,
  type EvaluationPreparationResult,
} from "./evaluation-execution-preparation.service.ts";
import type { EvaluationExecutionReceiptService } from "./evaluation-execution-receipt.service.ts";
import type { EvaluationInputsOffload } from "./evaluation-inputs-offload.service.ts";
import type { EvaluationQueryMatchService } from "./evaluation-query-match.service.ts";
import type { EvaluationResultColumnsService } from "./evaluation-result-columns.service.ts";
import type { EvaluationRetiredEvaluatorService } from "./evaluation-retired-evaluator.service.ts";
import type { EvaluationSettingsRecoverySwitchService } from "./evaluation-settings-recovery-switch.service.ts";
import type { OnlineEvaluationBudgetService } from "./online-evaluation-budget.service.ts";

const logger = createLogger("langwatch:evaluation-processing:execute-evaluation");

/** Coordinates preparation, external evaluation, and the reported event. */
export class EvaluationExecutionIntentService {
  static create(deps: ExecuteEvaluationCommandDeps): EvaluationExecutionIntentService {
    const erasedTraces = EvaluationErasedTraceService.create({ traces: deps.traces });
    const reportedEvents = EvaluationReportedEventService.create({
      inputsOffload: deps.inputsOffload,
      erasedTraces,
      ...(deps.dependents ? { dependents: deps.dependents } : {}),
    });
    const failures = EvaluationExecutionFailureService.create({
      reportedEvents,
      erasedTraces,
      retries: deps.retries,
      retryWindowMs: deps.retryWindowMs,
      ...(deps.resultColumns ? { resultColumns: deps.resultColumns } : {}),
    });

    return new EvaluationExecutionIntentService({
      preparation: EvaluationExecutionPreparationService.create(deps),
      outcome: EvaluationExecutionOutcomeService.create({
        executionReceipt: deps.executionReceipt,
        reportedEvents,
        failures,
        retiredJudges: deps.retiredJudges,
        ...(deps.monitorErrorRates ? { monitorErrorRates: deps.monitorErrorRates } : {}),
        ...(deps.resultColumns ? { resultColumns: deps.resultColumns } : {}),
        ...(deps.budgets ? { budgets: deps.budgets } : {}),
        ...(deps.backfills ? { backfills: deps.backfills } : {}),
      }),
      failures,
      reportedEvents,
      erasedTraces,
      ...(deps.resultColumns ? { resultColumns: deps.resultColumns } : {}),
      ...(deps.backfills ? { backfills: deps.backfills } : {}),
    });
  }

  private constructor(
    private readonly parts: {
      preparation: EvaluationExecutionPreparationService;
      outcome: EvaluationExecutionOutcomeService;
      failures: Pick<EvaluationExecutionFailureService, "handleBackfilled">;
      reportedEvents: EvaluationReportedEventService;
      erasedTraces: Pick<EvaluationErasedTraceService, "isErased">;
      resultColumns?: Pick<EvaluationResultColumnsService, "forOnlineRun">;
      backfills?: Pick<EvaluationBackfillProgressService, "admits" | "settle">;
    },
  ) {}

  async execute(data: ExecuteEvaluationCommandData): Promise<EvaluationProcessingEvent[]> {
    logger.debug(
      {
        tenantId: data.tenantId,
        evaluationId: data.evaluationId,
        evaluatorId: data.evaluatorId,
        traceId: data.traceId,
      },
      "Handling execute evaluation command",
    );

    return data.backfill ? this.runBackfilled(data) : this.run(data);
  }

  /** A backfilled trace is judged while its backfill runs, and counted there once it settles. */
  private async runBackfilled(
    data: ExecuteEvaluationCommandData,
  ): Promise<EvaluationProcessingEvent[]> {
    if (this.parts.backfills && !(await this.parts.backfills.admits(data))) {
      // A first attempt recorded nothing yet; a retried one would wait for ever, so it ends.
      if ((data.attempt ?? 1) <= 1) return [];
      const { details, reason } = BACKFILL_ENDED_SKIP;
      return this.reportSkip({ data, details, reason, resolved: undefined });
    }
    let events: EvaluationProcessingEvent[];
    try {
      events = await this.run(data);
    } catch (error) {
      const failed = await this.parts.failures.handleBackfilled({ data, error });
      if (failed.kind === "retried") return [];
      events = failed.events;
    }
    await this.parts.backfills?.settle({ data, events });
    return events;
  }

  private async run(data: ExecuteEvaluationCommandData): Promise<EvaluationProcessingEvent[]> {
    if (await this.parts.erasedTraces.isErased(data)) return [];
    const prepared = await this.parts.preparation.prepare(data);

    return this.handlePreparation(data, prepared);
  }

  handle(command: Command<ExecuteEvaluationCommandData>): Promise<EvaluationProcessingEvent[]> {
    return this.execute(command.data);
  }

  private handlePreparation(
    data: ExecuteEvaluationCommandData,
    prepared: EvaluationPreparationResult,
  ): Promise<EvaluationProcessingEvent[]> {
    if (prepared.kind === "drop") {
      // A retry that is dropped would leave the run retrying for ever, so it ends as skipped.
      if ((data.attempt ?? 1) <= 1) return Promise.resolve([]);
      return this.reportSkip({ data, details: prepared.reason, resolved: prepared.resolved });
    }

    if (prepared.kind === "reported-skip") {
      const { details, reason, resolved } = prepared;
      return this.reportSkip({ data, details, ...(reason ? { reason } : {}), resolved });
    }

    return this.parts.outcome.execute(data, prepared.value);
  }

  /** A skip after the monitor was read names the engine and version it resolved. */
  private async reportSkip({
    data,
    details,
    reason,
    resolved,
  }: {
    data: ExecuteEvaluationCommandData;
    details: string;
    reason?: string;
    resolved: ResolvedEvaluatorVersion | undefined;
  }): Promise<EvaluationProcessingEvent[]> {
    const evaluatorType = resolved?.evaluatorType ?? data.evaluatorType;
    const columns = await this.parts.resultColumns?.forOnlineRun({
      projectId: data.tenantId,
      evaluatorType,
      engine: resolved?.engine,
      threadId: data.threadId,
      judged: false,
      isBackfill: !!data.backfill,
      reason,
    });
    return this.parts.reportedEvents.emit(resolved ? { ...data, evaluatorType } : data, {
      status: "skipped",
      details,
      evaluatorVersion: resolved?.evaluatorVersion ?? null,
      ...(columns ? { columns } : {}),
    });
  }
}

export interface ExecuteEvaluationCommandDeps {
  /** Throws `MonitorNotFoundError` when the monitor was deleted after the command was queued. */
  monitors: Pick<MonitorApi, "getById">;
  /** Reads the evaluator version a micro-batch match was read at (ADR-246). */
  evaluators: Pick<EvaluatorApi, "getById">;
  traces: Pick<TraceApi, "getEvaluationSpans" | "getEvaluationEvents" | "findErasedTraceIds">;
  executionReceipt: Pick<EvaluationExecutionReceiptService, "execute">;
  azureSafetyCredentials: Pick<AzureSafetyCredentialsService, "resolveForTenant">;
  settingsRecovery: Pick<EvaluationSettingsRecoverySwitchService, "isDisabled">;
  /** The judge a check whose evaluator was retired runs as (ADR-286). */
  retiredJudges: Pick<EvaluationRetiredEvaluatorService, "judgesOf" | "askedModelOf">;
  /** Unattended runs spend only for an organization holding a confirmed member (ADR-220). */
  confirmedOrganization: Pick<EvaluationConfirmedOrganizationService, "allowsUnattendedSpend">;
  inputsOffload: EvaluationInputsOffload;
  /** How long an evaluator service that is not up is retried (evaluatorRetryWindowMinutes). */
  retryWindowMs: number;
  /** Sends the next attempt when the evaluator service was not up. */
  retries: Pick<EvaluationCommandDispatcherService, "retryEvaluation">;
  /** Counts each settled run toward its monitor's error rate; absent where nothing counts. */
  monitorErrorRates?: Pick<MonitorErrorRateService, "observe" | "runsLastHour">;
  /** The result columns an online run records; absent, runs record none. */
  resultColumns?: Pick<EvaluationResultColumnsService, "forOnlineRun">;
  /** Whether a trace-level match plan decides instead of the preconditions (ADR-239). */
  queryMatch?: Pick<
    EvaluationQueryMatchService,
    "decide" | "samplesByConversation" | "microbatchFlagFor" | "withTraceContent"
  >;
  /** Asked before a judge call, for the monitor's daily cap and the budgets over it (ADR-275). */
  budgets?: Pick<OnlineEvaluationBudgetService, "check">;
  /** Asked around each backfilled trace, and told how it settled (ADR-277). */
  backfills?: Pick<
    EvaluationBackfillProgressService,
    "admits" | "affords" | "addUnrecordedSpend" | "settle"
  >;
  /** Whether anything runs after a result, stamped on its reported event (ADR-254). */
  dependents?: Pick<EvaluationDependentPresenceService, "dependentsOf">;
}
