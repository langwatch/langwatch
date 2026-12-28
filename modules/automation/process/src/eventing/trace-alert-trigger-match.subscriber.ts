import {
  NOTIFY_TRIGGER_ACTIONS,
  triggerFiltersNeedEvaluation,
  type AutomationEvaluationSubscriberEvent,
  type AutomationTraceSubscriberContext,
  type TriggerSummary,
} from "@langwatch/automation-contract";

import type { AutomationMicrobatchQueue } from "../features/microbatch/services/automation-microbatch-queue.service.ts";
import type { AutomationMatchRecordMetricsSink } from "../features/runaway/services/automation-match-record-metrics.service.ts";
import type { AutomationTriggerMatchRecorder } from "../features/settlement/services/automation-trigger-match-dispatcher.service.ts";
import type { AutomationTraceTriggerCatalogueRepository } from "../repositories/automation-trace-trigger-catalogue.repository.ts";
import {
  anyTriggerHasQuery,
  triggerMatchPathFor,
  type TriggerMatchPath,
} from "../rules/trigger-match-path.rules.ts";
import { isTraceSampledIn } from "../rules/trigger-sample.rules.ts";
import { triggerQueryDigest } from "../rules/trigger-settlement.rules.ts";
import type { TriggerQueryFlag } from "../services/trigger-query-flag.service.ts";

/** Port of main's trace `triggerMatch` subscriber; trace applies its origin guard first. */
export async function handleTraceAlertTriggerMatch(
  deps: {
    triggers: Pick<AutomationTraceTriggerCatalogueRepository, "findActiveTraceTriggersForProject">;
    triggerMatches: AutomationTriggerMatchRecorder;
    metrics: Pick<AutomationMatchRecordMetricsSink, "countRecorded">;
    queryFlag: TriggerQueryFlag;
    microbatchQueue: AutomationMicrobatchQueue;
  },
  event: AutomationEvaluationSubscriberEvent,
  context: AutomationTraceSubscriberContext,
): Promise<void> {
  const traceId = context.aggregateId;
  if (!traceId) return;

  const triggers = await deps.triggers.findActiveTraceTriggersForProject(context.tenantId);
  const queryFlagOn = anyTriggerHasQuery(triggers) && (await deps.queryFlag.isOn(context.tenantId));
  let recorded = 0;
  let queuesForMicrobatch = false;
  for (const trigger of triggers) {
    const path = triggerMatchPathFor({ trigger, queryFlagOn });
    // A micro-batch plan is matched by the minute's ClickHouse pass, not recorded here.
    queuesForMicrobatch ||= path.kind === "microbatch" && path.plan.subject === "traces";
    if (!firesOnTrace({ path, trigger })) continue;
    if (!isTraceSampledIn({ trigger, traceId })) continue;
    await deps.triggerMatches.send({
      tenantId: context.tenantId,
      occurredAt: event.occurredAt,
      triggerId: trigger.id,
      traceId,
      action: trigger.action,
      actionClass: NOTIFY_TRIGGER_ACTIONS.has(trigger.action) ? "notify" : "persist",
      traceDebounceMs: trigger.traceDebounceMs,
      notificationCadence: trigger.notificationCadence,
      ...(trigger.query ? { checkedQuery: triggerQueryDigest(trigger.query) } : {}),
    });
    recorded++;
  }
  deps.metrics.countRecorded({ path: "trace", count: recorded });
  if (queuesForMicrobatch) {
    await deps.microbatchQueue.append({
      projectId: context.tenantId,
      subject: "traces",
      traceId,
      evaluationId: null,
      occurredAt: event.occurredAt,
    });
  }
}

/** Whether a trigger's match is recorded from the settled trace itself. */
function firesOnTrace({
  path,
  trigger,
}: {
  path: TriggerMatchPath;
  trigger: TriggerSummary;
}): boolean {
  if (path.kind === "skip" || path.kind === "microbatch") return false;
  // An evaluations statement fires from the evaluation event only.
  if (path.kind === "plan" && path.plan.subject === "evaluations") return false;
  return !(path.kind === "legacy" && triggerFiltersNeedEvaluation(trigger.filters));
}
