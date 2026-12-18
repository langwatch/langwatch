import {
  matchesTriggerEvaluationRow,
  type TriggerEvaluationRow,
  type TriggerMatchPlan,
  type TriggerMatchRecordedEventData,
} from "@langwatch/automation-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";
import { isTraceOlderThanMaxAge } from "@langwatch/trace-contract";

import type { AutomationMicrobatchQueue } from "../features/microbatch/services/automation-microbatch-queue.service.ts";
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
  evaluationId?: string;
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
  traceResults: AutomationTraceResultRows;
  microbatchQueue: AutomationMicrobatchQueue;
};

/** Every result already stored on a trace, as rows an evaluations plan reads. */
export interface AutomationTraceResultRows {
  findTraceResultRows(input: {
    tenantId: string;
    traceId: string;
  }): Promise<TriggerEvaluationRow[]>;
}

/**
 * Results of one trace collapse into one pending job (evaluation-match-dedup.rules.ts), which
 * carries only the last one. An evaluations plan the carried row misses is checked against the
 * trace's stored results too, so a collapsed result is not lost; delivery claims once per trace.
 */
async function wakesOnTraceResults(input: {
  plan: TriggerMatchPlan;
  rows: () => Promise<TriggerEvaluationRow[]>;
}): Promise<boolean> {
  return (await input.rows()).some((row) => matchesTriggerEvaluationRow({ plan: input.plan, row }));
}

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
 * Whether a result is queued for an evaluations micro-batch plan: it has its own id and holds the
 * plan's evaluation-row conditions, so the queue holds only results ClickHouse may still match.
 */
function queuesResult(input: { plan: TriggerMatchPlan; evaluation: EvaluationState }): boolean {
  const { plan, evaluation } = input;
  if (plan.subject !== "evaluations" || !evaluation.evaluationId) return false;
  return evaluation.row === undefined || matchesTriggerEvaluationRow({ plan, row: evaluation.row });
}

/** The triggers a landed result wakes, and whether it is queued for a micro-batch trigger. */
async function triggersWoken(input: {
  deps: EvaluationAlertTriggerMatchDeps;
  active: readonly ActiveTrigger[];
  queryFlagOn: boolean;
  evaluation: EvaluationState;
  rows: () => Promise<TriggerEvaluationRow[]>;
}): Promise<{ triggers: ActiveTrigger[]; queuesForMicrobatch: boolean }> {
  const { deps, queryFlagOn, evaluation, rows } = input;
  const triggers: ActiveTrigger[] = [];
  let queuesForMicrobatch = false;
  for (const trigger of input.active) {
    if (wakes({ deps, trigger, queryFlagOn, row: evaluation.row })) {
      triggers.push(trigger);
      continue;
    }
    const path = triggerMatchPathFor({ trigger, queryFlagOn });
    if (path.kind === "microbatch") {
      queuesForMicrobatch ||= queuesResult({ plan: path.plan, evaluation });
      continue;
    }
    if (path.kind !== "plan" || path.plan.subject !== "evaluations") continue;
    if (await wakesOnTraceResults({ plan: path.plan, rows })) triggers.push(trigger);
  }
  return { triggers, queuesForMicrobatch };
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
  let stored: Promise<TriggerEvaluationRow[]> | undefined;
  const rows = () =>
    (stored ??= deps.traceResults.findTraceResultRows({ tenantId: context.tenantId, traceId }));
  const { triggers, queuesForMicrobatch } = await triggersWoken({
    deps,
    active,
    queryFlagOn,
    evaluation,
    rows,
  });
  if (triggers.length === 0 && !queuesForMicrobatch) return;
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
  if (queuesForMicrobatch && evaluation.evaluationId) {
    await deps.microbatchQueue.append({
      projectId: context.tenantId,
      subject: "evaluations",
      traceId,
      evaluationId: evaluation.evaluationId,
      occurredAt: event.occurredAt,
    });
  }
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
