import {
  isBatchAlertRule,
  parseValueAlertRule,
  type BatchAlertRule,
  type GraphTriggerEvaluationStatus,
  type TriggerSummary,
} from "@langwatch/automation-contract";
import type { EvaluationBatchWindowSettledEventData } from "@langwatch/evaluation-contract";
import { Temporal, toDate } from "@langwatch/time";

import type { AutomationClock } from "../../../repositories/automation.repositories.ts";
import type { TriggerRepository } from "../../../repositories/trigger.repository.ts";
import type { ValueAlertIncidentRepository } from "../../../repositories/value-alert-incident.repository.ts";
import {
  batchAlertGroupKey,
  batchAlertMetricLabel,
  batchAlertPeriodLabel,
  batchAlertShownValues,
  decideBatchAlert,
  isEarlierBatchWindow,
} from "../../../rules/batch-alert.rules.ts";
import type { AutomationLogger } from "../../../services/automation.service.ts";
import type { TriggerLatestEvaluationService } from "../../../services/trigger-latest-evaluation.service.ts";
import type { TriggerMonitorGateService } from "../../../services/trigger-monitor-gate.service.ts";
import type { TriggerQueryFlag } from "../../../services/trigger-query-flag.service.ts";
import type { ValueAlertDeliveryService } from "../../value-alert/services/value-alert-delivery.service.ts";

export type BatchAlertDeps = Readonly<{
  flag: TriggerQueryFlag;
  triggers: Pick<TriggerRepository, "findActiveForProject" | "findById" | "updateLastRunAt">;
  monitorGate: Pick<TriggerMonitorGateService, "classify">;
  incidents: Pick<ValueAlertIncidentRepository, "findOpen" | "findLastResolvedId" | "markResolved">;
  delivery: Pick<ValueAlertDeliveryService, "fire">;
  latestEvaluations: Pick<TriggerLatestEvaluationService, "record">;
  clock: AutomationClock;
  logger: AutomationLogger;
}>;

type Window = Omit<EvaluationBatchWindowSettledEventData, "tenantId" | "occurredAt">;

/** Thrown so the settled fact is delivered again: a retryable notification failed. */
export class BatchAlertNotDeliveredError extends Error {
  constructor(readonly triggerId: string) {
    super("A batch alert's notification failed; the settled window is delivered again");
    this.name = "BatchAlertNotDeliveredError";
  }
}

/**
 * Alerts on the batch results of an online evaluation: each settled window is checked once
 * against every active batch alert following that evaluation. A window opens its own incident,
 * so a redelivered fact finds it and sends nothing twice. ADR-263; spec: trigger-batch-alerts.
 */
export class BatchAlertService {
  static create(deps: BatchAlertDeps): BatchAlertService {
    return new BatchAlertService(deps);
  }

  private constructor(private readonly deps: BatchAlertDeps) {}

  async handleWindowSettled(window: Window): Promise<void> {
    const { projectId, monitorId } = window;
    if (!(await this.deps.flag.isOn(projectId))) return;
    const following = (await this.deps.triggers.findActiveForProject(projectId)).filter(
      (trigger) => trigger.monitorId === monitorId && readBatchRule(trigger).isBatch,
    );
    if (following.length === 0) return;
    const states = await this.deps.monitorGate.classify({ projectId, triggers: following });
    let undelivered: string | undefined;
    for (const summary of following) {
      const state = states.get(summary.id);
      if (state === "missing" || state === "paused") continue;
      const status = await this.checkContained({ summary, window });
      if (status === "not_delivered") undelivered ??= summary.id;
    }
    if (undelivered !== undefined) throw new BatchAlertNotDeliveredError(undelivered);
  }

  /** One alert's failure never stops the others: it reads as not delivered, so the fact returns. */
  private async checkContained({
    summary,
    window,
  }: {
    summary: TriggerSummary;
    window: Window;
  }): Promise<GraphTriggerEvaluationStatus | undefined> {
    try {
      return await this.check({ summary, window });
    } catch (error) {
      this.deps.logger.warn(
        {
          projectId: window.projectId,
          triggerId: summary.id,
          error: error instanceof Error ? error.message : String(error),
        },
        "a batch alert could not be checked; the settled window is delivered again",
      );
      return "not_delivered";
    }
  }

  private async check({
    summary,
    window,
  }: {
    summary: TriggerSummary;
    window: Window;
  }): Promise<GraphTriggerEvaluationStatus | undefined> {
    const request = { projectId: window.projectId, triggerId: summary.id };
    const trigger = await this.deps.triggers.findById(request);
    if (!trigger?.active || trigger.deleted || trigger.monitorId !== window.monitorId) {
      return undefined;
    }
    const read = readBatchRule(trigger);
    if (!read.isBatch) return undefined;
    const { rule } = read;
    const groupKey = batchAlertGroupKey(window);
    const open = await this.deps.incidents.findOpen(request);
    const sameWindow = open.find((incident) => incident.groupKey === groupKey);
    if (sameWindow && sameWindow.sendPendingAt === null) return "already_firing";
    if ((await this.deps.incidents.findLastResolvedId({ ...request, groupKey })) !== null) {
      return "already_firing";
    }
    const now = this.deps.clock.now();
    for (const incident of open) {
      if (!isEarlierBatchWindow({ groupKey: incident.groupKey, periodEndMs: window.periodEndMs })) {
        continue;
      }
      await this.deps.incidents.markResolved({
        id: incident.id,
        projectId: request.projectId,
        now,
      });
    }
    const { decision, value } = decideBatchAlert({ rule, window });
    let status: GraphTriggerEvaluationStatus = "not_breached";
    if (decision === "fire") {
      const shown = batchAlertShownValues({
        metric: rule.batch.metric,
        value: value ?? 0,
        threshold: rule.threshold,
      });
      const outcome = await this.deps.delivery.fire({
        trigger,
        groupKey,
        metricLabel: batchAlertMetricLabel(rule.batch),
        rule: { ...rule, threshold: shown.threshold },
        timePeriodMinutes: (window.periodEndMs - window.periodStartMs) / 60_000,
        value: shown.value,
        window: {
          start: Temporal.Instant.fromEpochMilliseconds(window.periodStartMs),
          end: Temporal.Instant.fromEpochMilliseconds(window.periodEndMs),
        },
        periodLabel: batchAlertPeriodLabel(window),
        now,
      });
      status = outcome === "fire" ? "fired" : outcome;
    }
    await this.deps.triggers.updateLastRunAt(request);
    await this.deps.latestEvaluations.record({
      ...request,
      evaluatedAt: toDate(now),
      verdict: decision === "no_value" ? "skipped" : status,
      observedValue: value,
      threshold: rule.threshold,
      operator: rule.operator,
      timePeriodMinutes: null,
      skipCode: decision === "no_value" ? "not_enough_results" : null,
    });
    return status;
  }
}

type BatchRuleRead =
  | Readonly<{ isBatch: true; rule: BatchAlertRule }>
  | Readonly<{ isBatch: false }>;

/** The stored rule of a batch alert; any other trigger reads as not a batch alert. */
function readBatchRule(trigger: { actionParams: Record<string, unknown> }): BatchRuleRead {
  const rule = parseValueAlertRule(trigger.actionParams);
  return rule && isBatchAlertRule(rule) ? { isBatch: true, rule } : { isBatch: false };
}
