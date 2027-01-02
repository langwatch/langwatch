import {
  AZURE_SAFETY_NOT_CONFIGURED_MESSAGE,
  isAzureEvaluatorType,
  type ExecuteEvaluationCommandData,
} from "@langwatch/evaluation-contract";
import { judgeEngineOnSettings, type EvaluatorEngine } from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
import { isInstantEvalJudgedModelId } from "@langwatch/model-provider-contract";
import {
  withoutQueryOnlyPrecondition,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";

import { NOT_RUN_SKIP_REASONS } from "../../../rules/evaluation-backfill.rules.ts";
import {
  MICROBATCH_SKIP,
  microbatchRevisionOf,
} from "../../../rules/evaluation-microbatch.rules.ts";
import { selectedVariablesOf } from "../../../rules/evaluation-missing-variables.rules.ts";
import {
  type ResolvedEvaluatorVersion,
  resolvedVersionOf,
} from "../../../rules/evaluation-resolved-version.rules.ts";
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
import type { EvaluationQueryMatch } from "./evaluation-query-match.service.ts";
import type { EvaluationSettingsRecoverySwitchService } from "./evaluation-settings-recovery-switch.service.ts";
import { EvaluationTracePreconditionCheckService } from "./evaluation-trace-precondition-check.service.ts";

const logger = createLogger("langwatch:evaluation-processing:execute-evaluation");

type Monitor = MonitorWithEvaluator;

/** The evaluator, or the version a match was read at, no longer reads. */
const GONE_REVISION_CODES: ReadonlySet<string> = new Set([
  "evaluator_not_found",
  "evaluator_version_not_found",
]);

export type PreparedEvaluation = {
  monitor: Monitor;
  /** The engine the resolved evaluator version names, else the monitor's own. */
  evaluatorType: string;
  /** The version number the monitor resolved; null when the evaluator has no versions. */
  evaluatorVersion: number | null;
  /** How the resolved version judges (ADR-234); null when its legacy type is unknown. */
  engine: EvaluatorEngine | null;
  settings: Record<string, unknown> | null | undefined;
  /** The settings of a retired id as they were saved: its run reads its judge from them again. */
  savedSettings?: Record<string, unknown> | null | undefined;
  source: EvaluatorSettingsSource;
  /** The variables the micro-batch's statement selected; absent, the mappings build the data. */
  variables?: Readonly<Record<string, unknown>>;
  /** The names the monitor's query gives the judge; absent when its own mappings do. */
  selectedVariables?: readonly string[];
  /** Judged at a version the monitor no longer runs, so it says nothing about the current one. */
  isHistorical?: boolean;
};

type ReportedSkip = {
  kind: "reported-skip";
  details: string;
  /** Why the evaluation could not run at all; absent for what the trace itself decided. */
  reason?: string;
  resolved?: ResolvedEvaluatorVersion;
};

export type EvaluationPreparationResult =
  | { kind: "ready"; value: PreparedEvaluation }
  | ReportedSkip
  | { kind: "drop"; reason: string; resolved?: ResolvedEvaluatorVersion };

/**
 * Whether a match still answers to the stored preconditions: on a row the move or a write naming
 * them marked (ADR-274), for a match the arriving trace or conversation end makes, never a batch
 * item. An older query row keeps a match deciding alone (ADR-239).
 */
function appliesPreconditions(input: {
  data: ExecuteEvaluationCommandData;
  monitor: Monitor;
  match: EvaluationQueryMatch;
}): boolean {
  return (
    input.monitor.preconditionsAfterQuery === true &&
    input.match.kind === "matched" &&
    !input.data.batch
  );
}

/** Preconditions that hold for every trace without reading it. */
function isEmptyPreconditions(preconditions: unknown): boolean {
  return (
    preconditions === null ||
    preconditions === undefined ||
    (Array.isArray(preconditions) && preconditions.length === 0)
  );
}

/** A micro-batch match dropped because the revision it matched at no longer runs. */
function goneRevision({ data, reason }: { data: ExecuteEvaluationCommandData; reason: string }): {
  kind: "gone";
  reason: string;
} {
  logger.info(
    { tenantId: data.tenantId, evaluatorId: data.evaluatorId, traceId: data.traceId, reason },
    "A micro-batch match was dropped: the revision it matched at no longer runs",
  );
  return { kind: "gone", reason };
}

export class EvaluationExecutionPreparationService {
  static create(input: {
    monitors: ExecuteEvaluationCommandDeps["monitors"];
    evaluators: ExecuteEvaluationCommandDeps["evaluators"];
    traces: ExecuteEvaluationCommandDeps["traces"];
    azureSafetyCredentials: Pick<AzureSafetyCredentialsService, "resolveForTenant">;
    settingsRecovery: Pick<EvaluationSettingsRecoverySwitchService, "isDisabled">;
    confirmedOrganization: Pick<EvaluationConfirmedOrganizationService, "allowsUnattendedSpend">;
    retiredJudges: ExecuteEvaluationCommandDeps["retiredJudges"];
    queryMatch?: ExecuteEvaluationCommandDeps["queryMatch"];
  }): EvaluationExecutionPreparationService {
    return new EvaluationExecutionPreparationService(
      input,
      EvaluationTracePreconditionCheckService.create(input),
      EvaluatorSettingsService.create(),
    );
  }

  private constructor(
    private readonly deps: {
      monitors: ExecuteEvaluationCommandDeps["monitors"];
      evaluators: ExecuteEvaluationCommandDeps["evaluators"];
      traces: ExecuteEvaluationCommandDeps["traces"];
      azureSafetyCredentials: Pick<AzureSafetyCredentialsService, "resolveForTenant">;
      settingsRecovery: Pick<EvaluationSettingsRecoverySwitchService, "isDisabled">;
      confirmedOrganization: Pick<EvaluationConfirmedOrganizationService, "allowsUnattendedSpend">;
      retiredJudges: ExecuteEvaluationCommandDeps["retiredJudges"];
      queryMatch?: ExecuteEvaluationCommandDeps["queryMatch"];
    },
    private readonly traceChecks: EvaluationTracePreconditionCheckService,
    private readonly settings: EvaluatorSettingsService,
  ) {}

  async prepare(data: ExecuteEvaluationCommandData): Promise<EvaluationPreparationResult> {
    const read = await this.monitorToRun(data);
    if (read.kind !== "read") return read;
    let { monitor } = read;
    const { live, isHistorical } = read;

    const resolvedVersion = resolvedVersionOf(monitor);
    const { evaluatorType } = resolvedVersion;
    const drop = (reason: string) => ({ kind: "drop" as const, reason, resolved: resolvedVersion });
    const skip =
      (await this.unconfirmedSkip({ data, resolved: resolvedVersion })) ??
      (await this.azureSkip({ data, resolved: resolvedVersion }));
    if (skip) {
      return skip;
    }

    // One flag read decides both the sample and the route, so a conversation stays on one path.
    const microbatchFlag = this.deps.queryMatch?.microbatchFlagFor({ projectId: data.tenantId });
    const byConversation =
      (await this.deps.queryMatch?.samplesByConversation({
        data,
        monitor: live,
        microbatchFlag,
      })) ?? false;
    if (!this.isSampled({ data, monitor, byConversation })) {
      return drop("Excluded by sampling");
    }

    const match: EvaluationQueryMatch = this.deps.queryMatch
      ? await this.deps.queryMatch.decide({
          data,
          monitor: live,
          judgedBy: monitor,
          microbatchFlag,
        })
      : { kind: "preconditions" };
    // The query-only precondition holds the old path back; a query match never reads it (ADR-274).
    if (match.kind === "matched") {
      monitor = { ...monitor, preconditions: withoutQueryOnlyPrecondition(monitor.preconditions) };
    }
    const decided = await this.decidedByMatch({
      data,
      monitor,
      match,
      resolvedVersion,
      isHistorical,
    });
    if (decided) return decided;
    if (match.kind === "matched" && match.mappings)
      monitor = { ...monitor, mappings: match.mappings };

    const { preconditions } = monitor;
    const spans = await this.traceChecks.spansFor({ data, evaluatorType, preconditions });
    if (!this.traceChecks.requiredFieldsArePresent({ data, evaluatorType, spans })) {
      return drop("Evaluator required fields not met");
    }

    // A match answers to the stored preconditions too, as the old path does (ADR-274).
    if (appliesPreconditions({ data, monitor, match }) || match.kind !== "matched") {
      const decision = await this.traceChecks.decide({ data, monitor, spans });
      if (decision.kind !== "met") return { ...decision, resolved: resolvedVersion };
    }

    if (match.kind === "matched") {
      const ready = await this.readyEvaluation({ data, monitor, resolvedVersion, isHistorical });
      const selected = selectedVariablesOf({ match, plan: monitor.matchPlan });
      return { kind: "ready", value: { ...ready, ...selected } };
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
    isHistorical,
  }: {
    data: ExecuteEvaluationCommandData;
    monitor: Monitor;
    match: EvaluationQueryMatch;
    resolvedVersion: ResolvedEvaluatorVersion;
    isHistorical: boolean;
  }): Promise<EvaluationPreparationResult | null> {
    if (match.kind === "unmatched") {
      return { kind: "drop", reason: match.reason, resolved: resolvedVersion };
    }
    if (match.kind === "skipped") {
      return { kind: "reported-skip", details: match.reason, resolved: resolvedVersion };
    }
    if (match.kind !== "matched" || !match.variables) return null;
    if (
      appliesPreconditions({ data, monitor, match }) &&
      !isEmptyPreconditions(monitor.preconditions)
    ) {
      const spans = await this.traceChecks.spansFor({
        data,
        evaluatorType: resolvedVersion.evaluatorType,
        preconditions: monitor.preconditions,
      });
      const decision = await this.traceChecks.decide({ data, monitor, spans });
      if (decision.kind !== "met") return { ...decision, resolved: resolvedVersion };
    }
    const ready = await this.readyEvaluation({ data, monitor, resolvedVersion, isHistorical });
    const selected = selectedVariablesOf({ match, plan: monitor.matchPlan });
    return { kind: "ready", value: { ...ready, ...selected, variables: match.variables } };
  }

  /** The monitor the run judges with; a micro-batch match keeps the version it matched at. */
  private async monitorToRun(
    data: ExecuteEvaluationCommandData,
  ): Promise<
    | { kind: "read"; monitor: Monitor; live: Monitor; isHistorical: boolean }
    | ReportedSkip
    | { kind: "drop"; reason: string }
  > {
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
    if (!data.microbatch) return { kind: "read", monitor, live: monitor, isHistorical: false };
    const revision = await this.matchedRevision({ data, monitor });
    return revision.kind === "gone"
      ? { kind: "drop", reason: revision.reason }
      : {
          kind: "read",
          monitor: revision.monitor,
          live: monitor,
          isHistorical: revision.isHistorical,
        };
  }

  /** The monitor with the evaluator version a micro-batch match was read at (ADR-246). */
  private async matchedRevision({
    data,
    monitor,
  }: {
    data: ExecuteEvaluationCommandData;
    monitor: Monitor;
  }): Promise<
    { kind: "ready"; monitor: Monitor; isHistorical: boolean } | { kind: "gone"; reason: string }
  > {
    const revision = microbatchRevisionOf({ matched: data.microbatch?.evaluator, monitor });
    // The settings the match was made with judge it, whatever was saved since.
    const { parameters } = data.microbatch ?? {};
    const matched = parameters === undefined ? monitor : { ...monitor, parameters };
    if (revision.kind === "current")
      return { kind: "ready", monitor: matched, isHistorical: false };
    if (revision.kind === "pinned") {
      try {
        const evaluator = await this.deps.evaluators.getById({
          projectId: data.tenantId,
          id: revision.evaluatorId,
          version: revision.version,
        });
        return { kind: "ready", monitor: { ...matched, evaluator }, isHistorical: true };
      } catch (error) {
        if (!(error instanceof HandledError && GONE_REVISION_CODES.has(error.code))) throw error;
        return goneRevision({ data, reason: MICROBATCH_SKIP.revisionGone });
      }
    }
    return goneRevision({ data, reason: revision.reason });
  }

  /** The settings a ready run hands the judge, and the judge engine those settings dispatch. */
  private async readyEvaluation({
    data,
    monitor,
    resolvedVersion,
    isHistorical = false,
  }: {
    data: ExecuteEvaluationCommandData;
    monitor: Monitor;
    resolvedVersion: ResolvedEvaluatorVersion;
    isHistorical?: boolean;
  }): Promise<PreparedEvaluation> {
    const resolved = this.settings.resolve({
      config: monitor.evaluator?.config as Record<string, unknown> | null,
      parameters: monitor.parameters as Record<string, unknown> | null,
      evaluatorRecordType: monitor.evaluator?.type,
      recoveryDisabled: await this.deps.settingsRecovery.isDisabled(),
    });
    this.logRecovery(data, resolved.source, resolved.settings);
    const [retired] = await this.deps.retiredJudges.judgesOf({
      projectId: data.tenantId,
      evaluatorType: resolvedVersion.evaluatorType,
      settings: resolved.settings,
    });
    // Its budget, its variables and its failing answers are the ones of the judge it runs as.
    if (retired) {
      return {
        monitor,
        ...resolvedVersion,
        engine: retired.engine,
        settings: { ...resolved.settings, ...retired.settings },
        savedSettings: resolved.settings,
        source: resolved.source,
        ...(isHistorical ? { isHistorical } : {}),
      };
    }
    const engine = resolvedVersion.engine
      ? judgeEngineOnSettings({
          engine: resolvedVersion.engine,
          settings: resolved.settings,
          isDecisionModel: isInstantEvalJudgedModelId,
        })
      : null;

    return {
      monitor,
      ...resolvedVersion,
      engine,
      ...resolved,
      ...(isHistorical ? { isHistorical } : {}),
    };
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

    const details = AZURE_SAFETY_NOT_CONFIGURED_MESSAGE;
    const reason = NOT_RUN_SKIP_REASONS.azureNotConfigured;
    return { kind: "reported-skip", details, reason, resolved };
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

    const details = UNCONFIRMED_ORGANIZATION_SKIP_DETAILS;
    const reason = NOT_RUN_SKIP_REASONS.unconfirmedOrganization;
    return { kind: "reported-skip", details, reason, resolved };
  }

  private isSampled({
    data,
    monitor,
    byConversation,
  }: {
    data: ExecuteEvaluationCommandData;
    monitor: Monitor;
    /** The run takes the conversation path: its query runs and the flags are on. */
    byConversation: boolean;
  }): boolean {
    const { sample } = monitor;
    // A retry or a micro-batch match was picked before; keep it even if the rate changed since.
    if ((data.attempt ?? 1) > 1 || data.microbatch) return true;

    // A conversation-level query samples whole conversations (ADR-260 decision 7).
    const sampled = isEvaluationSampled({
      traceId: byConversation ? `conversation:${data.threadId}` : data.traceId,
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
