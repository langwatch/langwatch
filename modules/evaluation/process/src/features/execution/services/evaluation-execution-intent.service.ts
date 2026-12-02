import type {
  ExecuteEvaluationCommandData,
  EvaluationProcessingEvent,
} from "@langwatch/evaluation-contract";
import type { Command } from "@langwatch/eventing";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import type { TraceApi } from "@langwatch/trace-contract";

import type { EvaluationCommandDispatcherService } from "../../../services/evaluation-command-dispatcher.service.ts";
import { EvaluationReportedEventService } from "../../../services/evaluation-reported-event.service.ts";
import type { AzureSafetyCredentialsService } from "../../evaluators/services/azure-safety-credentials.service.ts";
import type { MonitorErrorRateService } from "../../monitors/services/monitor-error-rate.service.ts";
import type { EvaluationConfirmedOrganizationService } from "./evaluation-confirmed-organization.service.ts";
import { EvaluationExecutionOutcomeService } from "./evaluation-execution-outcome.service.ts";
import {
  EvaluationExecutionPreparationService,
  type EvaluationPreparationResult,
  type ResolvedEvaluatorVersion,
} from "./evaluation-execution-preparation.service.ts";
import type { EvaluationExecutionReceiptService } from "./evaluation-execution-receipt.service.ts";
import type { EvaluationInputsOffload } from "./evaluation-inputs-offload.service.ts";
import type { EvaluationSettingsRecoverySwitchService } from "./evaluation-settings-recovery-switch.service.ts";

const logger = createLogger("langwatch:evaluation-processing:execute-evaluation");

/** Coordinates preparation, external evaluation, and the reported event. */
export class EvaluationExecutionIntentService {
  static create(deps: ExecuteEvaluationCommandDeps): EvaluationExecutionIntentService {
    const reportedEvents = EvaluationReportedEventService.create(deps.inputsOffload);

    return new EvaluationExecutionIntentService(
      EvaluationExecutionPreparationService.create(deps),
      EvaluationExecutionOutcomeService.create({
        executionReceipt: deps.executionReceipt,
        reportedEvents,
        retries: deps.retries,
        retryWindowMs: deps.retryWindowMs,
        ...(deps.monitorErrorRates ? { monitorErrorRates: deps.monitorErrorRates } : {}),
      }),
      reportedEvents,
    );
  }

  private constructor(
    private readonly preparation: EvaluationExecutionPreparationService,
    private readonly outcome: EvaluationExecutionOutcomeService,
    private readonly reportedEvents: EvaluationReportedEventService,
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

    const prepared = await this.preparation.prepare(data);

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
      return this.reportSkip({ data, details: prepared.details, resolved: prepared.resolved });
    }

    return this.outcome.execute(data, prepared.value);
  }

  /** A skip after the monitor was read names the engine and version it resolved. */
  private reportSkip({
    data,
    details,
    resolved,
  }: {
    data: ExecuteEvaluationCommandData;
    details: string;
    resolved: ResolvedEvaluatorVersion | undefined;
  }): Promise<EvaluationProcessingEvent[]> {
    return this.reportedEvents.emit(
      resolved ? { ...data, evaluatorType: resolved.evaluatorType } : data,
      { status: "skipped", details, evaluatorVersion: resolved?.evaluatorVersion ?? null },
    );
  }
}

export interface ExecuteEvaluationCommandDeps {
  /** Throws `MonitorNotFoundError` when the monitor was deleted after the command was queued. */
  monitors: Pick<MonitorApi, "getById">;
  traces: Pick<TraceApi, "getEvaluationSpans" | "getEvaluationEvents">;
  executionReceipt: Pick<EvaluationExecutionReceiptService, "execute">;
  azureSafetyCredentials: Pick<AzureSafetyCredentialsService, "resolveForTenant">;
  settingsRecovery: Pick<EvaluationSettingsRecoverySwitchService, "isDisabled">;
  /** Unattended runs spend only for an organization holding a confirmed member (ADR-210). */
  confirmedOrganization: Pick<EvaluationConfirmedOrganizationService, "allowsUnattendedSpend">;
  inputsOffload: EvaluationInputsOffload;
  /** How long an evaluator service that is not up is retried (evaluatorRetryWindowMinutes). */
  retryWindowMs: number;
  /** Sends the next attempt when the evaluator service was not up. */
  retries: Pick<EvaluationCommandDispatcherService, "retryEvaluation">;
  /** Counts each settled run toward its monitor's error rate; absent where nothing counts. */
  monitorErrorRates?: Pick<MonitorErrorRateService, "observe">;
}
