import {
  matchesTriggerEvaluationRow,
  type TriggerEvaluationRow,
  type TriggerMatchPlan,
  type TriggerMatchRecordedEventData,
} from "@langwatch/automation-contract";
import { isUnreactedEvaluationOrigin } from "@langwatch/evaluation-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";
import { isTraceTooOldForEvaluationAlert } from "@langwatch/trace-contract";

import type { TriggerLabelRemovalService } from "../features/label/services/trigger-label-removal.service.ts";
import type { AutomationMicrobatchQueue } from "../features/microbatch/services/automation-microbatch-queue.service.ts";
import type { AutomationMatchRecordMetricsSink } from "../features/runaway/services/automation-match-record-metrics.service.ts";
import type { AutomationTriggerMatchRecorder } from "../features/settlement/services/automation-trigger-match-dispatcher.service.ts";
import {
  isStaleEvaluationEvent,
  isTerminalEvaluationStatus,
} from "../rules/evaluation-match-dedup.rules.ts";
import { deriveLabelRemovedOnPass } from "../rules/trigger-label.rules.ts";
import { anyTriggerHasQuery, triggerMatchPathFor } from "../rules/trigger-match-path.rules.ts";
import { isTraceSampledIn } from "../rules/trigger-sample.rules.ts";
import { triggerQueryDigest } from "../rules/trigger-settlement.rules.ts";
import type { AutomationEvaluationTraceSummary } from "../services/automation-evaluation-subscriber.service.ts";
import type { AutomationEvaluationTriggerFilter } from "../services/automation-evaluation-trigger-filter.service.ts";
import type { TriggerMonitorGateService } from "../services/trigger-monitor-gate.service.ts";
import type { TriggerQueryFlag } from "../services/trigger-query-flag.service.ts";

const NOTIFY_TRIGGER_ACTIONS = new Set(["SEND_EMAIL", "SEND_SLACK_MESSAGE", "SEND_WEBHOOK"]);

type EvaluationEvent = { occurredAt: number; createdAt?: number };
type EvaluationState = {
  status: string;
  traceId?: string | null;
  row?: TriggerEvaluationRow;
  evaluationId?: string;
};

const logger = createLogger("langwatch:automation:evaluation-alert-trigger-match-subscriber");

interface ActiveTraceTriggerReader {
  findActiveTraceTriggersForProject(projectId: string): Promise<
    {
      id: string;
      action: TriggerMatchRecordedEventData["action"];
      actionParams: Record<string, unknown>;
      filters: Record<string, unknown>;
      filterQuery: string | null;
      query?: string | null;
      monitorId?: string | null;
      matchPlan?: TriggerMatchPlan | null;
      traceDebounceMs: number;
      notificationCadence: TriggerMatchRecordedEventData["notificationCadence"];
    }[]
  >;
}

type ActiveTrigger = Awaited<
  ReturnType<ActiveTraceTriggerReader["findActiveTraceTriggersForProject"]>
>[number];

type EvaluationAlertTriggerMatchDeps = {
  automation: ActiveTraceTriggerReader;
  traces: AutomationEvaluationTraceSummary;
  triggerMatches: AutomationTriggerMatchRecorder;
  evaluationFilters: AutomationEvaluationTriggerFilter;
  metrics: Pick<AutomationMatchRecordMetricsSink, "countRecorded">;
  queryFlag: TriggerQueryFlag;
  microbatchQueue: AutomationMicrobatchQueue;
  /** Leaves out a woken trigger whose evaluation is gone, until the deleted fact deletes it. */
  monitorGate: Pick<TriggerMonitorGateService, "findWithLiveSubject">;
  labels: Pick<TriggerLabelRemovalService, "removeTriggerLabel">;
};

/**
 * Whether this result wakes the trigger: an evaluations plan checks the result itself, a traces
 * plan or an old filter wakes when it reads evaluations (spec: trigger-query.feature).
 */
function wakes(input: {
  deps: EvaluationAlertTriggerMatchDeps;
  trigger: ActiveTrigger;
  queryFlagOn: boolean;
  row: TriggerEvaluationRow | undefined;
}): boolean {
  const { deps, trigger, queryFlagOn, row } = input;
  const path = triggerMatchPathFor({ trigger, queryFlagOn });
  if (path.kind === "skip" || path.kind === "microbatch") return false;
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

/**
 * Whether a micro-batch trigger queues this result: it holds the plan's evaluation-row
 * conditions, so the queue holds only results ClickHouse may still match.
 */
function queuesForMicrobatch(input: {
  trigger: ActiveTrigger;
  queryFlagOn: boolean;
  evaluation: EvaluationState;
}): boolean {
  const { trigger, queryFlagOn, evaluation } = input;
  const path = triggerMatchPathFor({ trigger, queryFlagOn });
  if (path.kind !== "microbatch" || path.plan.subject !== "evaluations") return false;
  return (
    evaluation.row === undefined ||
    matchesTriggerEvaluationRow({ plan: path.plan, row: evaluation.row })
  );
}

/** A passing result of the evaluation a label trigger watches takes its label off the trace. */
async function removeLabelsOnPass(input: {
  deps: EvaluationAlertTriggerMatchDeps;
  active: readonly ActiveTrigger[];
  queryFlagOn: boolean;
  row: TriggerEvaluationRow | undefined;
  tenantId: string;
  traceId: string;
}): Promise<void> {
  for (const trigger of input.active) {
    const label = deriveLabelRemovedOnPass({
      trigger,
      queryFlagOn: input.queryFlagOn,
      row: input.row,
    });
    if (label === undefined) continue;
    await input.deps.labels.removeTriggerLabel({
      tenantId: input.tenantId,
      traceId: input.traceId,
      triggerId: trigger.id,
      label,
    });
  }
}

/** Records one match per sampled-in trigger; returns how many it recorded. */
async function sendTriggerMatches({
  deps,
  triggers,
  tenantId,
  traceId,
  occurredAt,
}: {
  deps: EvaluationAlertTriggerMatchDeps;
  triggers: readonly ActiveTrigger[];
  tenantId: string;
  traceId: string;
  occurredAt: number;
}): Promise<number> {
  let recorded = 0;
  for (const trigger of triggers) {
    if (!isTraceSampledIn({ trigger, traceId })) continue;
    // Every idempotency-key input comes from the committed event or the trigger's config, never
    // the clock at handling, so a redelivery re-sends an identical, store-deduped command.
    await deps.triggerMatches.send({
      tenantId: tenantId,
      occurredAt,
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
  return recorded;
}

export async function handleEvaluationAlertTriggerMatch(
  deps: EvaluationAlertTriggerMatchDeps,
  event: EvaluationEvent,
  context: { tenantId: string; state: EvaluationState },
): Promise<void> {
  const now = nowInstant().epochMilliseconds;
  if (isStaleEvaluationEvent({ event, now })) return;
  const evaluation = context.state;
  // A backfill or audit result starts no automation, and adds or removes no label.
  if (isUnreactedEvaluationOrigin(evaluation.row?.origin)) return;
  if (!isTerminalEvaluationStatus(evaluation.status)) return;
  if (!evaluation.traceId) return;
  const traceId = evaluation.traceId;
  // The cached trigger list comes first: a project with no evaluation trigger pays no trace read.
  const active = await deps.automation.findActiveTraceTriggersForProject(context.tenantId);
  const queryFlagOn = anyTriggerHasQuery(active) && (await deps.queryFlag.isOn(context.tenantId));
  await removeLabelsOnPass({
    deps,
    active,
    queryFlagOn,
    row: evaluation.row,
    tenantId: context.tenantId,
    traceId,
  });
  const queuedId = active.some((trigger) =>
    queuesForMicrobatch({ trigger, queryFlagOn, evaluation }),
  )
    ? evaluation.evaluationId
    : undefined;
  const triggers = await deps.monitorGate.findWithLiveSubject({
    projectId: context.tenantId,
    triggers: active.filter((trigger) =>
      wakes({ deps, trigger, queryFlagOn, row: evaluation.row }),
    ),
  });
  if (triggers.length === 0 && queuedId === undefined) return;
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
  if (isTraceTooOldForEvaluationAlert({ trace: traceSummary, now })) return;
  if (queuedId !== undefined) {
    await deps.microbatchQueue.append({
      projectId: context.tenantId,
      subject: "evaluations",
      traceId,
      evaluationId: queuedId,
      occurredAt: event.occurredAt,
    });
  }
  const recorded = await sendTriggerMatches({
    deps,
    triggers,
    tenantId: context.tenantId,
    traceId,
    // The settle window runs from the result's own time, not the trace's: results of one trace
    // land at different moments, and settlement reads them back once the window closes.
    occurredAt: event.createdAt ?? event.occurredAt,
  });
  deps.metrics.countRecorded({ path: "evaluation", count: recorded });
}
