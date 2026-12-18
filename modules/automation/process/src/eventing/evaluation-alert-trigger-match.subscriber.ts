import {
  matchesTriggerEvaluationRow,
  type TriggerEvaluationRow,
  type TriggerMatchPlan,
  type TriggerMatchRecordedEventData,
} from "@langwatch/automation-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";
import { isTraceOlderThanMaxAge } from "@langwatch/trace-contract";

import type { AutomationMatchRecordMetricsSink } from "../features/runaway/services/automation-match-record-metrics.service.ts";
import type { AutomationTriggerMatchRecorder } from "../features/settlement/services/automation-trigger-match-dispatcher.service.ts";
import {
  isStaleEvaluationEvent,
  isTerminalEvaluationStatus,
} from "../rules/evaluation-match-dedup.rules.ts";
import { anyTriggerHasQuery, triggerMatchPathFor } from "../rules/trigger-match-path.rules.ts";
import type { AutomationEvaluationTraceSummary } from "../services/automation-evaluation-subscriber.service.ts";
import type { AutomationEvaluationTriggerFilter } from "../services/automation-evaluation-trigger-filter.service.ts";
import type { TriggerQueryFlag } from "../services/trigger-query-flag.service.ts";

const NOTIFY_TRIGGER_ACTIONS = new Set(["SEND_EMAIL", "SEND_SLACK_MESSAGE", "SEND_WEBHOOK"]);

type EvaluationEvent = { occurredAt: number; createdAt?: number };
type EvaluationState = {
  status: string;
  traceId?: string | null;
  row?: TriggerEvaluationRow;
};

const logger = createLogger("langwatch:automation:evaluation-alert-trigger-match-subscriber");

interface ActiveTraceTriggerReader {
  findActiveTraceTriggersForProject(projectId: string): Promise<
    {
      id: string;
      action: TriggerMatchRecordedEventData["action"];
      filters: Record<string, unknown>;
      filterQuery: string | null;
      query?: string | null;
      matchPlan?: TriggerMatchPlan | null;
      traceDebounceMs: number;
      notificationCadence: TriggerMatchRecordedEventData["notificationCadence"];
    }[]
  >;
}

type EvaluationAlertTriggerMatchDeps = {
  automation: ActiveTraceTriggerReader;
  traces: AutomationEvaluationTraceSummary;
  triggerMatches: AutomationTriggerMatchRecorder;
  evaluationFilters: AutomationEvaluationTriggerFilter;
  metrics: Pick<AutomationMatchRecordMetricsSink, "countRecorded">;
  queryFlag: TriggerQueryFlag;
};

/**
 * Whether this result wakes the trigger: an evaluations plan checks the result itself, a traces
 * plan or an old filter wakes when it reads evaluations (spec: trigger-query.feature).
 */
function wakes(input: {
  deps: EvaluationAlertTriggerMatchDeps;
  trigger: Awaited<
    ReturnType<ActiveTraceTriggerReader["findActiveTraceTriggersForProject"]>
  >[number];
  queryFlagOn: boolean;
  row: TriggerEvaluationRow | undefined;
}): boolean {
  const { deps, trigger, queryFlagOn, row } = input;
  const path = triggerMatchPathFor({ trigger, queryFlagOn });
  if (path.kind === "skip") return false;
  if (path.kind === "legacy") return deps.evaluationFilters.readsEvaluations(trigger);
  if (path.plan.subject === "evaluations") {
    return row !== undefined && matchesTriggerEvaluationRow({ plan: path.plan, row });
  }
  const { traceFilter } = path.plan;
  return (
    traceFilter !== null &&
    deps.evaluationFilters.readsEvaluations({ filters: {}, filterQuery: traceFilter })
  );
}

export async function handleEvaluationAlertTriggerMatch(
  deps: EvaluationAlertTriggerMatchDeps,
  event: EvaluationEvent,
  context: { tenantId: string; state: EvaluationState },
): Promise<void> {
  const now = nowInstant().epochMilliseconds;
  if (isStaleEvaluationEvent({ event, now })) return;
  const evaluation = context.state;
  if (!isTerminalEvaluationStatus(evaluation.status)) return;
  if (!evaluation.traceId) return;
  const traceId = evaluation.traceId;
  // The cached trigger list comes first: a project with no evaluation trigger pays no trace read.
  const active = await deps.automation.findActiveTraceTriggersForProject(context.tenantId);
  const queryFlagOn = anyTriggerHasQuery(active) && (await deps.queryFlag.isOn(context.tenantId));
  const triggers = active.filter((trigger) =>
    wakes({ deps, trigger, queryFlagOn, row: evaluation.row }),
  );
  if (triggers.length === 0) return;
  const traceSummary = await deps.traces.findSummary({
    projectId: context.tenantId,
    traceId,
  });
  if (!traceSummary) {
    logger.debug(
      { tenantId: context.tenantId, traceId },
      "Trace summary not found for evaluation automation match",
    );
    return;
  }
  if (isTraceOlderThanMaxAge({ trace: traceSummary, now })) return;
  let recorded = 0;
  for (const trigger of triggers) {
    // Same idempotency contract as traceAlertTriggerMatch.subscriber: all
    // idempotency-key inputs (triggerId, traceId, occurredAt) derive from
    // the committed event or trigger config — never wall-clock at handling
    // time — so redelivery re-sends identical, store-deduped commands.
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
  deps.metrics.countRecorded({ path: "evaluation", count: recorded });
}
