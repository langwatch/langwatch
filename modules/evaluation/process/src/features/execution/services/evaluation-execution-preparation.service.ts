import {
  AZURE_SAFETY_NOT_CONFIGURED_MESSAGE,
  isAzureEvaluatorType,
  resolveEvaluatorEngine,
  type ExecuteEvaluationCommandData,
} from "@langwatch/evaluation-contract";
import {
  judgeEngineOnSettings,
  readEvaluatorEngine,
  type EvaluatorEngine,
} from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
import { isDecisionModelId } from "@langwatch/model-provider-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import type { EvaluationTraceEvent, EvaluationTraceSpan } from "@langwatch/trace-contract";

import { isEvaluationSampled } from "../../../rules/evaluation-sampling.rules.ts";
import type { AzureSafetyCredentialsService } from "../../evaluators/services/azure-safety-credentials.service.ts";
import {
  EvaluatorSettingsService,
  type EvaluatorSettingsSource,
} from "../../evaluators/services/evaluator-settings.service.ts";
import {
  type EvaluationConfirmedOrganizationService,
  UNCONFIRMED_ORGANIZATION_SKIP_DETAILS,
} from "./evaluation-confirmed-organization.service.ts";
import type { ExecuteEvaluationCommandDeps } from "./evaluation-execution-intent.service.ts";
import { EvaluationPreconditionService } from "./evaluation-precondition.service.ts";
import type { EvaluationQueryMatch } from "./evaluation-query-match.service.ts";
import type { EvaluationSettingsRecoverySwitchService } from "./evaluation-settings-recovery-switch.service.ts";

const logger = createLogger("langwatch:evaluation-processing:execute-evaluation");

type Monitor = MonitorWithEvaluator;

export type PreparedEvaluation = {
  monitor: Monitor;
  /** The engine the resolved evaluator version names, else the monitor's own. */
  evaluatorType: string;
  /** The version number the monitor resolved; null when the evaluator has no versions. */
  evaluatorVersion: number | null;
  /** How the resolved version judges (ADR-234); null when its legacy type is unknown. */
  engine: EvaluatorEngine | null;
  settings: Record<string, unknown> | null | undefined;
  source: EvaluatorSettingsSource;
  /** The variables the micro-batch's statement selected; absent, the mappings build the data. */
  variables?: Readonly<Record<string, unknown>>;
};

/** The engine and version a monitor that was read resolved; absent before the monitor is read. */
export type ResolvedEvaluatorVersion = {
  evaluatorType: string;
  evaluatorVersion: number | null;
  engine: EvaluatorEngine | null;
};

type ReportedSkip = { kind: "reported-skip"; details: string; resolved?: ResolvedEvaluatorVersion };

export type EvaluationPreparationResult =
  | { kind: "ready"; value: PreparedEvaluation }
  | ReportedSkip
  | { kind: "drop"; reason: string; resolved?: ResolvedEvaluatorVersion };

/** The engine and version number of the evaluator version the monitor read. */
function resolvedVersionOf(monitor: Monitor): ResolvedEvaluatorVersion {
  const { evaluator } = monitor;
  // A monitor with no evaluator row reads as a built-in evaluator on its own check type.
  const reading = readEvaluatorEngine({
    ...(evaluator ?? {
      type: "evaluator",
      config: { evaluatorType: monitor.checkType, settings: monitor.parameters },
    }),
    isDecisionModel: isDecisionModelId,
  });
  return {
    evaluatorType: resolveEvaluatorEngine({
      config: evaluator?.config,
      checkType: monitor.checkType,
      evaluator,
    }),
    evaluatorVersion: evaluator?.version ?? null,
    engine: reading.kind === "engine" ? reading.engine : null,
  };
}

export class EvaluationExecutionPreparationService {
  static create(input: {
    monitors: ExecuteEvaluationCommandDeps["monitors"];
    traces: ExecuteEvaluationCommandDeps["traces"];
    azureSafetyCredentials: Pick<AzureSafetyCredentialsService, "resolveForTenant">;
    settingsRecovery: Pick<EvaluationSettingsRecoverySwitchService, "isDisabled">;
    confirmedOrganization: Pick<EvaluationConfirmedOrganizationService, "allowsUnattendedSpend">;
    queryMatch?: ExecuteEvaluationCommandDeps["queryMatch"];
  }): EvaluationExecutionPreparationService {
    return new EvaluationExecutionPreparationService(
      input,
      EvaluationPreconditionService.create(),
      EvaluatorSettingsService.create(),
    );
  }

  private constructor(
    private readonly deps: {
      monitors: ExecuteEvaluationCommandDeps["monitors"];
      traces: ExecuteEvaluationCommandDeps["traces"];
      azureSafetyCredentials: Pick<AzureSafetyCredentialsService, "resolveForTenant">;
      settingsRecovery: Pick<EvaluationSettingsRecoverySwitchService, "isDisabled">;
      confirmedOrganization: Pick<EvaluationConfirmedOrganizationService, "allowsUnattendedSpend">;
      queryMatch?: ExecuteEvaluationCommandDeps["queryMatch"];
    },
    private readonly preconditions: EvaluationPreconditionService,
    private readonly settings: EvaluatorSettingsService,
  ) {}

  async prepare(data: ExecuteEvaluationCommandData): Promise<EvaluationPreparationResult> {
    let monitor: Monitor;
    try {
      monitor = await this.deps.monitors.getById({
        projectId: data.tenantId,
        id: data.evaluatorId,
      });
    } catch (error) {
      if (!(error instanceof HandledError && error.code === "monitor_not_found")) throw error;
      logger.warn(
        { tenantId: data.tenantId, evaluatorId: data.evaluatorId },
        "Monitor not found — skipping evaluation",
      );

      return { kind: "reported-skip", details: "Monitor not found" };
    }

    const resolvedVersion = resolvedVersionOf(monitor);
    const { evaluatorType } = resolvedVersion;
    const drop = (reason: string) => ({ kind: "drop" as const, reason, resolved: resolvedVersion });
    const skip =
      (await this.unconfirmedSkip({ data, resolved: resolvedVersion })) ??
      (await this.azureSkip({ data, resolved: resolvedVersion }));
    if (skip) {
      return skip;
    }

    if (!this.isSampled(data, monitor.sample)) {
      return drop("Excluded by sampling");
    }

    const match: EvaluationQueryMatch = this.deps.queryMatch
      ? await this.deps.queryMatch.decide({ data, monitor })
      : { kind: "preconditions" };
    const decided = await this.decidedByMatch({ data, monitor, match, resolvedVersion });
    if (decided) return decided;
    if (match.kind === "matched" && match.mappings)
      monitor = { ...monitor, mappings: match.mappings };

    const spans = await this.deps.traces.getEvaluationSpans({
      tenantId: data.tenantId,
      traceId: data.traceId,
      occurredAtMs: data.occurredAt,
    });
    if (!this.preconditions.requiredFieldsArePresent({ evaluatorType, spans })) {
      logger.debug(
        {
          tenantId: data.tenantId,
          evaluatorId: data.evaluatorId,
          traceId: data.traceId,
        },
        "Evaluator required fields not met — skipping evaluation",
      );

      return drop("Evaluator required fields not met");
    }

    if (match.kind === "matched") {
      return {
        kind: "ready",
        value: await this.readyEvaluation({ data, monitor, resolvedVersion }),
      };
    }

    if (!(await this.preconditionsMet({ data, monitor, spans }))) {
      return drop("Preconditions not met");
    }

    return { kind: "ready", value: await this.readyEvaluation({ data, monitor, resolvedVersion }) };
  }

  /**
   * What the match plan settles before the trace's spans are read: a drop, a reported skip, or a
   * run the micro-batch matched with the variables it carries (ADR-246). Null when it settles none.
   */
  private async decidedByMatch({
    data,
    monitor,
    match,
    resolvedVersion,
  }: {
    data: ExecuteEvaluationCommandData;
    monitor: Monitor;
    match: EvaluationQueryMatch;
    resolvedVersion: ResolvedEvaluatorVersion;
  }): Promise<EvaluationPreparationResult | null> {
    if (match.kind === "unmatched") {
      return { kind: "drop", reason: match.reason, resolved: resolvedVersion };
    }
    if (match.kind === "skipped") {
      return { kind: "reported-skip", details: match.reason, resolved: resolvedVersion };
    }
    if (match.kind !== "matched" || !match.variables) return null;
    const ready = await this.readyEvaluation({ data, monitor, resolvedVersion });
    return { kind: "ready", value: { ...ready, variables: match.variables } };
  }

  /** The monitor's preconditions on the trace's spans, and its events when one reads them. */
  private async preconditionsMet({
    data,
    monitor,
    spans,
  }: {
    data: ExecuteEvaluationCommandData;
    monitor: Monitor;
    spans: EvaluationTraceSpan[];
  }): Promise<boolean> {
    const events = await this.loadEvents(data, monitor.preconditions);
    const met = this.preconditions.areMet({
      data,
      preconditions: monitor.preconditions,
      spans,
      events,
    });
    if (!met) {
      logger.debug(
        { tenantId: data.tenantId, evaluatorId: data.evaluatorId, traceId: data.traceId },
        "Preconditions not met — skipping evaluation",
      );
    }
    return met;
  }

  /** The settings a ready run hands the judge, and the judge engine those settings dispatch. */
  private async readyEvaluation({
    data,
    monitor,
    resolvedVersion,
  }: {
    data: ExecuteEvaluationCommandData;
    monitor: Monitor;
    resolvedVersion: ResolvedEvaluatorVersion;
  }): Promise<PreparedEvaluation> {
    const resolved = this.settings.resolve({
      config: monitor.evaluator?.config as Record<string, unknown> | null,
      parameters: monitor.parameters as Record<string, unknown> | null,
      evaluatorRecordType: monitor.evaluator?.type,
      recoveryDisabled: await this.deps.settingsRecovery.isDisabled(),
    });
    this.logRecovery(data, resolved.source, resolved.settings);
    const engine = resolvedVersion.engine
      ? judgeEngineOnSettings({
          engine: resolvedVersion.engine,
          settings: resolved.settings,
          isDecisionModel: isDecisionModelId,
        })
      : null;

    return { monitor, ...resolvedVersion, engine, ...resolved };
  }

  private async azureSkip({
    data,
    resolved,
  }: {
    data: ExecuteEvaluationCommandData;
    resolved: ResolvedEvaluatorVersion;
  }): Promise<ReportedSkip | null> {
    if (!isAzureEvaluatorType(resolved.evaluatorType)) {
      return null;
    }

    const credentials = await this.deps.azureSafetyCredentials.resolveForTenant({
      tenantId: data.tenantId,
    });
    if (credentials.kind === "configured") return null;

    logger.warn(
      {
        tenantId: data.tenantId,
        evaluatorId: data.evaluatorId,
        evaluatorType: resolved.evaluatorType,
      },
      "Azure Safety provider not configured — skipping evaluation",
    );

    return { kind: "reported-skip", details: AZURE_SAFETY_NOT_CONFIGURED_MESSAGE, resolved };
  }

  /** ADR-220: an organization with no confirmed member runs no unattended spend. */
  private async unconfirmedSkip({
    data,
    resolved,
  }: {
    data: ExecuteEvaluationCommandData;
    resolved: ResolvedEvaluatorVersion;
  }): Promise<ReportedSkip | null> {
    const projectId = data.tenantId;
    if (await this.deps.confirmedOrganization.allowsUnattendedSpend({ projectId })) return null;

    logger.info(
      {
        tenantId: data.tenantId,
        evaluatorId: data.evaluatorId,
        reason: "organization_unconfirmed",
      },
      "Skipping evaluation: the organization holds no confirmed member",
    );

    return { kind: "reported-skip", details: UNCONFIRMED_ORGANIZATION_SKIP_DETAILS, resolved };
  }

  private isSampled(data: ExecuteEvaluationCommandData, sample: number): boolean {
    // A retry was already picked by the first attempt; keep it even if the rate changed since.
    if ((data.attempt ?? 1) > 1) return true;

    const sampled = isEvaluationSampled({
      traceId: data.traceId,
      monitorId: data.evaluatorId,
      sample,
    });
    if (!sampled) {
      logger.debug(
        { tenantId: data.tenantId, evaluatorId: data.evaluatorId, traceId: data.traceId, sample },
        "Evaluation excluded by sampling",
      );
    }

    return sampled;
  }

  private async loadEvents(
    data: ExecuteEvaluationCommandData,
    preconditions: unknown,
  ): Promise<EvaluationTraceEvent[] | null> {
    if (!this.preconditions.needEvents(preconditions)) {
      return null;
    }

    return this.deps.traces.getEvaluationEvents({
      tenantId: data.tenantId,
      traceId: data.traceId,
    });
  }

  private logRecovery(
    data: ExecuteEvaluationCommandData,
    source: EvaluatorSettingsSource,
    settings: Record<string, unknown> | null | undefined,
  ): void {
    if (source !== "top-level-recovery") {
      return;
    }

    logger.info(
      {
        tenantId: data.tenantId,
        evaluatorId: data.evaluatorId,
        traceId: data.traceId,
        recoveredKeyCount: Object.keys(settings ?? {}).length,
        recoveredPrompt: Object.hasOwn(settings ?? {}, "prompt"),
      },
      "Recovered evaluator settings from the top level of config — langwatch#6397 affected config",
    );
  }
}
