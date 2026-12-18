import {
  NOTIFY_TRIGGER_ACTIONS,
  triggerFiltersNeedEvaluation,
  type AutomationEvaluationSubscriberEvent,
  type AutomationTraceSubscriberContext,
} from "@langwatch/automation-contract";

import type { AutomationMatchRecordMetricsSink } from "../features/runaway/services/automation-match-record-metrics.service.ts";
import type { AutomationTriggerMatchRecorder } from "../features/settlement/services/automation-trigger-match-dispatcher.service.ts";
import type { AutomationTraceTriggerCatalogueRepository } from "../repositories/automation-trace-trigger-catalogue.repository.ts";
import { anyTriggerHasQuery, triggerMatchPathFor } from "../rules/trigger-match-path.rules.ts";
import type { TriggerQueryFlag } from "../services/trigger-query-flag.service.ts";

/** Port of main's trace `triggerMatch` subscriber; trace applies its origin guard first. */
export async function handleTraceAlertTriggerMatch(
  deps: {
    triggers: Pick<AutomationTraceTriggerCatalogueRepository, "findActiveTraceTriggersForProject">;
    triggerMatches: AutomationTriggerMatchRecorder;
    metrics: Pick<AutomationMatchRecordMetricsSink, "countRecorded">;
    queryFlag: TriggerQueryFlag;
  },
  event: AutomationEvaluationSubscriberEvent,
  context: AutomationTraceSubscriberContext,
): Promise<void> {
  const traceId = context.aggregateId;
  if (!traceId) return;

  const triggers = await deps.triggers.findActiveTraceTriggersForProject(context.tenantId);
  const queryFlagOn = anyTriggerHasQuery(triggers) && (await deps.queryFlag.isOn(context.tenantId));
  let recorded = 0;
  for (const trigger of triggers) {
    const path = triggerMatchPathFor({ trigger, queryFlagOn });
    if (path.kind === "skip") continue;
    // An evaluations statement fires from the evaluation event only.
    if (path.kind === "plan" && path.plan.subject === "evaluations") continue;
    if (path.kind === "legacy" && triggerFiltersNeedEvaluation(trigger.filters)) continue;
    await deps.triggerMatches.send({
      tenantId: context.tenantId,
      occurredAt: event.occurredAt,
      triggerId: trigger.id,
      traceId,
      action: trigger.action,
      actionClass: NOTIFY_TRIGGER_ACTIONS.has(trigger.action) ? "notify" : "persist",
      traceDebounceMs: trigger.traceDebounceMs,
      notificationCadence: trigger.notificationCadence,
    });
    recorded++;
  }
  deps.metrics.countRecorded({ path: "trace", count: recorded });
}
