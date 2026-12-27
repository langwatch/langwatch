import { auditLogIntentSchema, type AuditLogApi } from "@langwatch/audit-log-contract";
import {
  GRAPH_TRIGGER_REAL_TIME_DEBOUNCE_MS,
  graphTriggerActivityGroupKey,
  MAX_TRACE_DEBOUNCE_MS,
  RECORD_TRIGGER_MATCH_COMMAND_TYPE,
  TRIGGER_MATCH_COALESCE_MAX_BATCH,
  TRIGGER_MATCH_RECORDED_EVENT_TYPE,
  triggerMatchRecordedEventDataSchema,
} from "@langwatch/automation-contract";
import {
  EVALUATION_BATCH_WINDOW_SETTLED_EVENT_TYPE,
  EVALUATION_COMPLETED_EVENT_TYPE,
  EVALUATION_REPORTED_EVENT_TYPE,
  evaluationBatchWindowSettledEventDataSchema,
  evaluationCompletedEventDataSchema,
  evaluationReportedEventDataSchema,
  isUnreactedEvaluationOrigin,
  isUnreactedEvaluationReport,
} from "@langwatch/evaluation-contract";
import {
  defineAggregate,
  definePipeline,
  defineCommand,
  type Event,
  EventSchema,
  type LaneAlias,
  type RetentionPolicyResolver,
} from "@langwatch/eventing";
import {
  MONITOR_DELETED_EVENT_TYPE,
  MONITOR_REPLICATED_EVENT_TYPE,
  monitorDeletedEventDataSchema,
  monitorReplicatedEventDataSchema,
} from "@langwatch/monitor-contract";
import { nowInstant } from "@langwatch/time";
import {
  ORIGIN_RESOLVED_EVENT_TYPE,
  originResolvedEventDataSchema,
  SPAN_RECEIVED_EVENT_TYPE,
} from "@langwatch/trace-contract";
import { importedSpanDataSchema, isImportedSpan } from "@langwatch/trace-contract/trace-import";
import { z } from "zod";

import type { BatchAlertService } from "../features/batch-alert/services/batch-alert.service.ts";
import type { AutomationIntentRetentionRepository } from "../repositories/automation-intent-retention.repository.ts";
import type { TriggerSentRetentionRepository } from "../repositories/trigger-sent-retention.repository.ts";
import {
  evaluationMatchDedupeId,
  evaluationMatchGroupKey,
} from "../rules/evaluation-match-dedup.rules.ts";
import {
  INITIAL_SETTLEMENT_STATE,
  triggerSettlementStateSchema,
} from "../rules/trigger-settlement-state.rules.ts";
import {
  addPending,
  digestBatchKey,
  confirmedTraceIdsField,
  drainDue,
  pagePersistMatches,
  settledMatchOf,
  settleWindowBucket,
} from "../rules/trigger-settlement.rules.ts";
import type { AutomationEvaluationSubscriberService } from "../services/automation-evaluation-subscriber.service.ts";
import type { TriggerFollowUpLifecycleService } from "../services/trigger-follow-up-lifecycle.service.ts";
import { pruneAuditIntents, recordAuditIntent } from "./automation-audit.intent.ts";
import {
  AUTOMATION_AUDIT_INITIAL_STATE,
  AUTOMATION_AUDIT_MAX_ATTEMPTS,
  AUTOMATION_AUDIT_PROCESS_NAME,
  AUTOMATION_AUDIT_PRUNE_INTENT,
  AUTOMATION_AUDIT_PRUNE_INTERVAL_MS,
  AUTOMATION_AUDIT_RECORD_INTENT,
  automationAuditPruneSchema,
  automationAuditPruneWake,
  automationAuditStateSchema,
} from "./automation-audit.process.ts";
import type { AutomationScheduledIntent } from "./graph-alert-sweep.intent.ts";
import { runGraphAlertSweep } from "./graph-alert-sweep.intent.ts";
import {
  GRAPH_ALERT_SWEEP_INTERVAL_MS,
  graphAlertSweepStateSchema,
  graphAlertSweepWake,
  sweepSchema,
} from "./graph-alert-sweep.process.ts";
import {
  ConfigureReportScheduleCommand,
  PauseReportScheduleCommand,
  RequestReportRunCommand,
  ResumeReportScheduleCommand,
  SettleReportRunCommand,
} from "./report-schedule.commands.ts";
import {
  reportScheduleEventSchemas,
  reportScheduleConfiguredEventSchema,
  reportSchedulePausedEventSchema,
  reportScheduleResumedEventSchema,
  reportRunRequestedEventSchema,
  reportRunSettledEventSchema,
} from "./report-schedule.events.ts";
import {
  REPORT_DISPATCH_MAX_ATTEMPTS,
  REPORT_SCHEDULE_INTENT_TYPES,
  reportDispatchIntentSchema,
  runReportDispatch,
  type ReportDispatcher,
  type ReportRunSettlement,
} from "./report-schedule.intent.ts";
import {
  INITIAL_REPORT_SCHEDULE_STATE,
  REPORT_SCHEDULE_PROCESS_NAME,
  reportRunRequested,
  reportRunSettled,
  reportScheduleConfigured,
  reportSchedulePaused,
  reportScheduleResumed,
  reportScheduleWake,
  reportScheduleStateSchema,
} from "./report-schedule.process.ts";
import { pruneTriggerSent } from "./trigger-sent-retention.intent.ts";
import {
  TRIGGER_SENT_PRUNE_INTENT,
  TRIGGER_SENT_PRUNE_INTERVAL_MS,
  TRIGGER_SENT_PRUNE_LEASE_MS,
  TRIGGER_SENT_PRUNE_MAX_ATTEMPTS,
  TRIGGER_SENT_RETENTION_INITIAL_STATE,
  TRIGGER_SENT_RETENTION_PROCESS_NAME,
  triggerSentPruneSchema,
  triggerSentRetentionStateSchema,
  triggerSentRetentionWake,
} from "./trigger-sent-retention.process.ts";
import type { AutomationSettlementExecutor } from "./trigger-settlement.intent.ts";
import {
  logOverflowIntentSchema,
  notifyDigestIntentSchema,
  persistMatchIntentSchema,
  TRIGGER_SETTLEMENT_INTENT_TYPES,
} from "./trigger-settlement.intent.ts";

type TriggerMatchKeyInput = {
  triggerId: string;
  traceId: string;
  occurredAt: number;
  traceDebounceMs: number;
};

function recordTriggerMatchIdempotencyKey(input: TriggerMatchKeyInput): string {
  const { triggerId, traceId, occurredAt, traceDebounceMs } = input;
  return `${triggerId}:${traceId}:${settleWindowBucket({ occurredAt, traceDebounceMs })}`;
}

/** Queue twin of the idempotency key: drops at staging only what the event log would drop. */
export function recordTriggerMatchDedupeId(
  input: TriggerMatchKeyInput & { tenantId: string },
): string {
  return `${input.tenantId}:${recordTriggerMatchIdempotencyKey(input)}`;
}

/** The micro-batch's confirmed traces and the checked queries on an intent, only when any. */
function confirmedOf(batch: {
  confirmedTraceIds?: string[];
  checkedQueries?: Record<string, string>;
}): { confirmedTraceIds?: string[]; checkedQueries?: Record<string, string> } {
  return {
    ...(batch.confirmedTraceIds ? { confirmedTraceIds: batch.confirmedTraceIds } : {}),
    ...(batch.checkedQueries ? { checkedQueries: batch.checkedQueries } : {}),
  };
}

/** Outlives every trigger's settle window; the key is released at dispatch either way. */
export const RECORD_TRIGGER_MATCH_DEDUP_TTL_MS = Math.max(MAX_TRACE_DEBOUNCE_MS, 30_000);

export const RecordTriggerMatchCommand = defineCommand({
  commandType: RECORD_TRIGGER_MATCH_COMMAND_TYPE,
  eventType: TRIGGER_MATCH_RECORDED_EVENT_TYPE,
  eventVersion: "2026-07-18",
  aggregateType: "trigger",
  schema: triggerMatchRecordedEventDataSchema,
  aggregateId: ({ triggerId }) => triggerId,
  groupKey: ({ triggerId }) => triggerId,
  idempotencyKey: recordTriggerMatchIdempotencyKey,
  spanAttributes: ({ triggerId, traceId, actionClass }) => ({
    "automation.trigger.id": triggerId,
    "automation.trace.id": traceId,
    "automation.action.class": actionClass,
  }),
});

const triggerMatchRecordedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(TRIGGER_MATCH_RECORDED_EVENT_TYPE),
  data: triggerMatchRecordedEventDataSchema,
});

/** Only the executor dependencies are injected — the process-manager
 *  topology itself (states, intents, evolve/wake handlers, outbox tuning)
 *  is defined inline below, ADR-052 "Approved builder API". */
export interface AutomationsPipelineDeps {
  /** Where the audit outbox writes, after the request that recorded the intent committed. */
  auditLog: AuditLogApi;
  scheduledIntents: AutomationScheduledIntent;
  settlement: AutomationSettlementExecutor;
  retention: AutomationIntentRetentionRepository;
  /** The fire rows the daily TriggerSent prune deletes once past retention. */
  triggerSentRetention: TriggerSentRetentionRepository;
  reports: ReportDispatcher;
  reportRuns: ReportRunSettlement;
  /** Each tenant's retention, stamped on the trigger event rows. */
  tenantRetention?: RetentionPolicyResolver | undefined;
  /** Trigger matching and graph sweeps, woken by trace's and evaluation's own events (§9). */
  peerReactions: Pick<
    AutomationEvaluationSubscriberService,
    "handleTraceActivity" | "handleEvaluationSettled" | "handleEvaluationGraphTriggerActivity"
  >;
  /** Removes or copies an online evaluation's follow-up actions from monitor's facts. */
  followUps: Pick<TriggerFollowUpLifecycleService, "deleteForMonitor" | "copyForReplica">;
  /** Alerts on a settled window of a batch-level online evaluation (ADR-263). */
  batchAlerts: Pick<BatchAlertService, "handleWindowSettled">;
}

/** Main's trigger-match settle windows: trace 30s, evaluation 10s with a 30s dedup. */
const TRACE_MATCH_SETTLE_MS = 30_000;
const EVALUATION_MATCH_DELAY_MS = 10_000;
const EVALUATION_MATCH_DEDUP_TTL_MS = 30_000;

/** Main's trigger-match debounce: one job per aggregate, carrying its window's last event. */
function settlePerAggregate(input: { lane: string; delay: number; ttlMs: number }) {
  return {
    delay: input.delay,
    deduplication: {
      makeId: (event: Event) => `subscriber:${input.lane}:${event.tenantId}:${event.aggregateId}`,
      ttlMs: input.ttlMs,
    },
  };
}

/** Evaluation matching reads every settled result, one at a time per trace. */
function settlePerResult(input: { lane: string; delay: number; ttlMs: number }) {
  return {
    delay: input.delay,
    deduplication: {
      makeId: (event: Event) =>
        evaluationMatchDedupeId({ lane: input.lane, event, now: nowInstant().epochMilliseconds }),
      ttlMs: input.ttlMs,
    },
    groupKeyFn: (event: Event) =>
      evaluationMatchGroupKey({ event, now: nowInstant().epochMilliseconds }),
    limitedSlots: "first" as const,
  };
}

/** Main's graph-alert debounce: one sweep per tenant per window, in one lane per tenant. */
const GRAPH_ACTIVITY_OPTIONS = {
  delay: GRAPH_TRIGGER_REAL_TIME_DEBOUNCE_MS,
  deduplication: {
    makeId: graphTriggerActivityGroupKey,
    ttlMs: GRAPH_TRIGGER_REAL_TIME_DEBOUNCE_MS,
    extend: false,
    replace: false,
  },
  groupKeyFn: graphTriggerActivityGroupKey,
};

/** Evaluation reports sweep like any activity; one nothing reacts to has its own dedup slot. */
const EVALUATION_REPORTED_GRAPH_ACTIVITY_OPTIONS = {
  ...GRAPH_ACTIVITY_OPTIONS,
  limitedSlots: "first" as const,
  deduplication: {
    ...GRAPH_ACTIVITY_OPTIONS.deduplication,
    makeId: (event: Event) =>
      isUnreactedEvaluationReport(event)
        ? `${graphTriggerActivityGroupKey(event)}:history:${event.aggregateId}`
        : graphTriggerActivityGroupKey(event),
  },
};

/** The whole process-manager topology, factored out so its inferred return type can be named. */
const buildAutomationsPipeline = (deps: AutomationsPipelineDeps) => {
  const pipeline = definePipeline({
    name: "automations",
    aggregate: defineAggregate({
      type: "trigger",
    }),
  })
    .withEvents([triggerMatchRecordedEventSchema, ...reportScheduleEventSchemas])
    .withCommand("recordTriggerMatch", RecordTriggerMatchCommand, {
      serializeByAggregate: true,
      // ADR-066 pillar 2: a hot trigger appends one match per trace. Coalesce a
      // backed-up trigger's matches into one multi-row insert instead of one
      // tiny insert per match.
      coalesceMaxBatch: TRIGGER_MATCH_COALESCE_MAX_BATCH,
      // Duplicates used to reach the serial trigger group and die only at the
      // idempotency key; dropping them at staging keeps that group short.
      deduplication: {
        makeId: recordTriggerMatchDedupeId,
        ttlMs: RECORD_TRIGGER_MATCH_DEDUP_TTL_MS,
        extend: false,
        replace: false,
      },
    })
    .withCommand("configureReportSchedule", ConfigureReportScheduleCommand)
    .withCommand("pauseReportSchedule", PauseReportScheduleCommand)
    .withCommand("resumeReportSchedule", ResumeReportScheduleCommand)
    .withCommand("requestReportRun", RequestReportRunCommand)
    .withCommand("settleReportRun", SettleReportRunCommand)
    .withProcessManager("triggerSettlement", (pm) =>
      pm
        .state(triggerSettlementStateSchema, INITIAL_SETTLEMENT_STATE)
        .intent(
          TRIGGER_SETTLEMENT_INTENT_TYPES.NOTIFY_DIGEST,
          notifyDigestIntentSchema,
          (payload, context) => deps.settlement.notifyDigest(payload, context),
        )
        .intent(
          TRIGGER_SETTLEMENT_INTENT_TYPES.PERSIST_MATCH,
          persistMatchIntentSchema,
          (payload, context) => deps.settlement.persistMatch(payload, context),
        )
        .intent(
          TRIGGER_SETTLEMENT_INTENT_TYPES.LOG_OVERFLOW,
          logOverflowIntentSchema,
          (payload, context) => deps.settlement.logOverflow(payload, context),
        )
        .on(triggerMatchRecordedEventSchema, (state, data, ctx) => {
          const { state: nextState, flushed, nextBoundary } = addPending(state, data, ctx.at);
          const flushedPersist = flushed.filter(({ match }) => match.actionClass === "persist");
          const flushedNotify = flushed.filter(({ match }) => match.actionClass !== "persist");
          return {
            state: nextState,
            // Cap hit: the oldest matches dispatch NOW instead of being
            // discarded — degraded batching under extreme load, never loss.
            intents:
              flushed.length > 0
                ? [
                    ...pagePersistMatches({
                      matches: flushedPersist.map(({ traceId, match }) => ({
                        ...settledMatchOf({ traceId, match }),
                        settleWindowBucket: match.settleWindowBucket,
                      })),
                    }).map((page) =>
                      ctx.intent("persistMatch", `persist:${page.pageKey}`, {
                        triggerId: ctx.key,
                        traceIds: page.traceIds,
                        ...confirmedOf(page),
                      }),
                    ),
                    ...flushedNotify.map(({ traceId, match }) =>
                      ctx.intent(
                        "notifyDigest",
                        `digest:${match.dispatchDueAt}:${digestBatchKey([traceId])}`,
                        {
                          triggerId: ctx.key,
                          traceIds: [traceId],
                          boundary: match.dispatchDueAt,
                          ...confirmedTraceIdsField([settledMatchOf({ traceId, match })]),
                        },
                      ),
                    ),
                    // Message key for outbox deduplication; keyed on trigger +
                    // minute to coalesce storms to one row per trigger per minute.
                    ctx.intent(
                      "logOverflow",
                      `overflow:${ctx.key}:${Math.floor(ctx.at / 60_000)}`,
                      {
                        triggerId: ctx.key,
                        flushed: flushed.length,
                        totalFlushed: nextState.overflowFlushed,
                      },
                    ),
                  ]
                : undefined,
            nextWakeAt: nextBoundary,
          };
        })
        .onWake((state, ctx) => {
          // Drain everything overdue by the handling instant, not only what was
          // due by the slot this wake was armed for: a late wake settles the
          // whole backlog in one commit instead of one boundary per re-arm.
          const due = drainDue(state, Math.max(ctx.at, ctx.now));
          return {
            state: due.state,
            intents: [
              ...due.boundaries.map((boundary) =>
                ctx.intent(
                  "notifyDigest",
                  `digest:${boundary.key}:${digestBatchKey(boundary.traceIds)}`,
                  {
                    triggerId: ctx.key,
                    traceIds: boundary.traceIds,
                    boundary: boundary.key,
                    ...confirmedOf(boundary),
                  },
                ),
              ),
              ...due.persistPages.map((page) =>
                ctx.intent("persistMatch", `persist:${page.pageKey}`, {
                  triggerId: ctx.key,
                  traceIds: page.traceIds,
                  ...confirmedOf(page),
                }),
              ),
            ],
            nextWakeAt: due.nextBoundary,
          };
        })
        // The lease covers a full page of degraded per-trace confirms with
        // room to spare (see PERSIST_PAGE_MAX); the dispatcher releases any
        // batch tail that would run past it.
        .outbox({ maxAttempts: 8, leaseDurationMs: 300_000 }),
    )
    .withProcessManager(REPORT_SCHEDULE_PROCESS_NAME, (pm) =>
      pm
        .state(reportScheduleStateSchema, INITIAL_REPORT_SCHEDULE_STATE)
        .intent(
          REPORT_SCHEDULE_INTENT_TYPES.DISPATCH,
          reportDispatchIntentSchema,
          runReportDispatch({ dispatcher: deps.reports, runs: deps.reportRuns }),
        )
        .on(reportScheduleConfiguredEventSchema, reportScheduleConfigured)
        .on(reportSchedulePausedEventSchema, reportSchedulePaused)
        .on(reportScheduleResumedEventSchema, reportScheduleResumed)
        .on(reportRunRequestedEventSchema, reportRunRequested)
        .on(reportRunSettledEventSchema, reportRunSettled)
        .onWake(reportScheduleWake)
        .outbox({ maxAttempts: REPORT_DISPATCH_MAX_ATTEMPTS, leaseDurationMs: 300_000 }),
    )
    .withProcessManager(AUTOMATION_AUDIT_PROCESS_NAME, (pm) =>
      pm
        .state(automationAuditStateSchema, AUTOMATION_AUDIT_INITIAL_STATE)
        .intent(
          AUTOMATION_AUDIT_RECORD_INTENT,
          auditLogIntentSchema,
          recordAuditIntent(deps.auditLog),
        )
        .intent(
          AUTOMATION_AUDIT_PRUNE_INTENT,
          automationAuditPruneSchema,
          pruneAuditIntents(deps.retention),
        )
        .schedule({ everyMs: AUTOMATION_AUDIT_PRUNE_INTERVAL_MS })
        .onWake(automationAuditPruneWake)
        .outbox({ maxAttempts: AUTOMATION_AUDIT_MAX_ATTEMPTS }),
    )
    .withProcessManager(TRIGGER_SENT_RETENTION_PROCESS_NAME, (pm) =>
      pm
        .state(triggerSentRetentionStateSchema, TRIGGER_SENT_RETENTION_INITIAL_STATE)
        .intent(
          TRIGGER_SENT_PRUNE_INTENT,
          triggerSentPruneSchema,
          pruneTriggerSent({ triggerSent: deps.triggerSentRetention }),
        )
        .schedule({ everyMs: TRIGGER_SENT_PRUNE_INTERVAL_MS })
        .onWake(triggerSentRetentionWake)
        .outbox({
          maxAttempts: TRIGGER_SENT_PRUNE_MAX_ATTEMPTS,
          leaseDurationMs: TRIGGER_SENT_PRUNE_LEASE_MS,
        }),
    )
    .withProcessManager("graphAlertSweep", (pm) =>
      pm
        .state(graphAlertSweepStateSchema, { lastSweepAt: null })
        .schedule({ everyMs: GRAPH_ALERT_SWEEP_INTERVAL_MS })
        .onWake(graphAlertSweepWake)
        .intent(
          "evaluateGraph",
          sweepSchema,
          runGraphAlertSweep(deps.scheduledIntents, deps.retention),
        ),
    )
    .withPeerSubscriber("traceSpanTriggerMatch", {
      eventType: SPAN_RECEIVED_EVENT_TYPE,
      // Reads only the imported mark: the folded summary is read through TraceApi at handling.
      data: importedSpanDataSchema,
      options: {
        ...settlePerAggregate({
          lane: "traceSpanTriggerMatch",
          delay: TRACE_MATCH_SETTLE_MS,
          ttlMs: TRACE_MATCH_SETTLE_MS,
        }),
        enqueue: { filter: (data) => !isImportedSpan(data) },
        // Matches against the trace's folded summary when it runs: order is not load-bearing (§9).
        onExhausted: "dead-letter",
      },
      handle: (_data, context) =>
        deps.peerReactions.handleTraceActivity({
          projectId: context.tenantId,
          traceId: context.aggregateId,
          eventType: SPAN_RECEIVED_EVENT_TYPE,
          occurredAt: context.occurredAt,
          createdAt: context.createdAt,
        }),
    })
    .withPeerSubscriber("traceOriginTriggerMatch", {
      eventType: ORIGIN_RESOLVED_EVENT_TYPE,
      data: originResolvedEventDataSchema,
      options: {
        ...settlePerAggregate({
          lane: "traceOriginTriggerMatch",
          delay: TRACE_MATCH_SETTLE_MS,
          ttlMs: TRACE_MATCH_SETTLE_MS,
        }),
        // Dated at its trace's start (ADR-087): the settle window counts from when it was written.
        scoreFn: (event) => event.createdAt,
      },
      handle: (data, context) =>
        deps.peerReactions.handleTraceActivity({
          projectId: context.tenantId,
          traceId: context.aggregateId,
          eventType: ORIGIN_RESOLVED_EVENT_TYPE,
          occurredAt: context.occurredAt,
          createdAt: context.createdAt,
          origin: data.origin,
        }),
    })
    .withPeerSubscriber("evaluationCompletedTriggerMatch", {
      eventType: EVALUATION_COMPLETED_EVENT_TYPE,
      data: evaluationCompletedEventDataSchema.pick({
        status: true,
        passed: true,
        score: true,
        label: true,
        reason: true,
        origin: true,
        costUsd: true,
        conversationId: true,
      }),
      options: settlePerResult({
        lane: "evaluationCompletedTriggerMatch",
        delay: EVALUATION_MATCH_DELAY_MS,
        ttlMs: EVALUATION_MATCH_DEDUP_TTL_MS,
      }),
      handle: (data, context) =>
        deps.peerReactions.handleEvaluationSettled({
          projectId: context.tenantId,
          evaluationId: context.aggregateId,
          status: data.status,
          result: data,
          occurredAt: context.occurredAt,
          createdAt: context.createdAt,
        }),
    })
    .withPeerSubscriber("evaluationReportedTriggerMatch", {
      eventType: EVALUATION_REPORTED_EVENT_TYPE,
      data: evaluationReportedEventDataSchema.pick({
        status: true,
        traceId: true,
        evaluatorId: true,
        evaluatorName: true,
        evaluatorType: true,
        evaluatorVersion: true,
        isGuardrail: true,
        passed: true,
        score: true,
        label: true,
        reason: true,
        origin: true,
        costUsd: true,
        conversationId: true,
      }),
      options: settlePerResult({
        lane: "evaluationReportedTriggerMatch",
        delay: EVALUATION_MATCH_DELAY_MS,
        ttlMs: EVALUATION_MATCH_DEDUP_TTL_MS,
      }),
      handle: (data, context) =>
        deps.peerReactions.handleEvaluationSettled({
          projectId: context.tenantId,
          evaluationId: context.aggregateId,
          status: data.status,
          traceId: data.traceId,
          result: data,
          occurredAt: context.occurredAt,
          createdAt: context.createdAt,
        }),
    })
    .withPeerSubscriber("traceSpanGraphActivity", {
      eventType: SPAN_RECEIVED_EVENT_TYPE,
      data: importedSpanDataSchema,
      options: {
        ...GRAPH_ACTIVITY_OPTIONS,
        enqueue: { filter: (data) => !isImportedSpan(data) },
      },
      handle: (_data, context) =>
        deps.peerReactions.handleEvaluationGraphTriggerActivity(
          { occurredAt: context.occurredAt },
          { tenantId: context.tenantId },
        ),
    })
    .withPeerSubscriber("traceOriginGraphActivity", {
      eventType: ORIGIN_RESOLVED_EVENT_TYPE,
      data: originResolvedEventDataSchema,
      options: GRAPH_ACTIVITY_OPTIONS,
      handle: (_data, context) =>
        deps.peerReactions.handleEvaluationGraphTriggerActivity(
          { occurredAt: context.occurredAt },
          { tenantId: context.tenantId },
        ),
    })
    .withPeerSubscriber("evaluationCompletedGraphActivity", {
      eventType: EVALUATION_COMPLETED_EVENT_TYPE,
      data: evaluationCompletedEventDataSchema.pick({}),
      options: { ...GRAPH_ACTIVITY_OPTIONS, limitedSlots: "first" },
      handle: (_data, context) =>
        deps.peerReactions.handleEvaluationGraphTriggerActivity(
          { occurredAt: context.occurredAt, createdAt: context.createdAt },
          { tenantId: context.tenantId },
        ),
    })
    .withPeerSubscriber("evaluationReportedGraphActivity", {
      eventType: EVALUATION_REPORTED_EVENT_TYPE,
      data: evaluationReportedEventDataSchema.pick({ origin: true }),
      options: EVALUATION_REPORTED_GRAPH_ACTIVITY_OPTIONS,
      // A backfill or audit result is no new activity, so it sweeps no graph trigger.
      handle: async (data, context) => {
        if (isUnreactedEvaluationOrigin(data.origin)) return;
        await deps.peerReactions.handleEvaluationGraphTriggerActivity(
          { occurredAt: context.occurredAt, createdAt: context.createdAt },
          { tenantId: context.tenantId },
        );
      },
    })
    // The delete re-reads the triggers still naming the monitor, so a redelivery writes nothing.
    .withPeerSubscriber("monitorDeletedFollowUps", {
      eventType: MONITOR_DELETED_EVENT_TYPE,
      data: monitorDeletedEventDataSchema,
      handle: ({ projectId, monitorId }) =>
        deps.followUps.deleteForMonitor({ projectId, monitorId }),
    })
    // The copy skips what the replica already holds, so a redelivery writes nothing new.
    .withPeerSubscriber("monitorReplicatedFollowUps", {
      eventType: MONITOR_REPLICATED_EVENT_TYPE,
      data: monitorReplicatedEventDataSchema,
      handle: async ({ projectId, monitorId, sourceProjectId, sourceMonitorId, actorId }) => {
        await deps.followUps.copyForReplica({
          projectId,
          monitorId,
          sourceProjectId,
          sourceMonitorId,
          actorId,
        });
      },
    })
    // A window opens its own incident, so a redelivered fact finds it and sends nothing twice.
    .withPeerSubscriber("evaluationBatchWindowSettledAlerts", {
      eventType: EVALUATION_BATCH_WINDOW_SETTLED_EVENT_TYPE,
      data: evaluationBatchWindowSettledEventDataSchema,
      handle: ({ tenantId: _tenantId, occurredAt: _occurredAt, ...window }) =>
        deps.batchAlerts.handleWindowSettled(window),
    })
    .withLaneAliases(MAIN_TRIGGER_LANE_ALIASES);
  return (deps.tenantRetention ? pipeline.withRetention(deps.tenantRetention) : pipeline).build();
};

/** The `automations` pipeline definition, as its eventing module registers it. */
export type AutomationsPipeline = ReturnType<typeof buildAutomationsPipeline>;

class AutomationsPipelineAdapter {
  private constructor(private readonly deps: AutomationsPipelineDeps) {}

  static create(deps: AutomationsPipelineDeps): AutomationsPipelineAdapter {
    return new AutomationsPipelineAdapter(deps);
  }

  static createPipeline(
    deps: AutomationsPipelineDeps,
  ): ReturnType<typeof buildAutomationsPipeline> {
    return AutomationsPipelineAdapter.create(deps).build();
  }

  build(): ReturnType<typeof buildAutomationsPipeline> {
    return buildAutomationsPipeline(this.deps);
  }
}

export const createAutomationsPipeline = AutomationsPipelineAdapter.createPipeline.bind(
  AutomationsPipelineAdapter,
);

/** Main's four trigger lanes (trace, evaluation) are peer subscribers now, one per event type. */
function triggerLaneAliases({
  from,
  successors,
}: {
  from: string;
  successors: readonly { eventType: string; lane: string }[];
}): readonly LaneAlias[] {
  return successors.map(({ eventType, lane }) => ({
    from,
    to: { jobType: "subscriber", lane },
    eventTypes: [eventType],
  }));
}

const MAIN_TRIGGER_LANE_ALIASES: readonly LaneAlias[] = [
  ...triggerLaneAliases({
    from: "trace_processing:reactor:triggerMatch",
    successors: [
      { eventType: SPAN_RECEIVED_EVENT_TYPE, lane: "traceSpanTriggerMatch" },
      { eventType: ORIGIN_RESOLVED_EVENT_TYPE, lane: "traceOriginTriggerMatch" },
    ],
  }),
  ...triggerLaneAliases({
    from: "trace_processing:subscriber:graphTriggerActivity",
    successors: [
      { eventType: SPAN_RECEIVED_EVENT_TYPE, lane: "traceSpanGraphActivity" },
      { eventType: ORIGIN_RESOLVED_EVENT_TYPE, lane: "traceOriginGraphActivity" },
    ],
  }),
  ...triggerLaneAliases({
    from: "evaluation_processing:reactor:triggerMatch",
    successors: [
      { eventType: EVALUATION_COMPLETED_EVENT_TYPE, lane: "evaluationCompletedTriggerMatch" },
      { eventType: EVALUATION_REPORTED_EVENT_TYPE, lane: "evaluationReportedTriggerMatch" },
    ],
  }),
  ...triggerLaneAliases({
    from: "evaluation_processing:subscriber:graphTriggerActivity",
    successors: [
      { eventType: EVALUATION_COMPLETED_EVENT_TYPE, lane: "evaluationCompletedGraphActivity" },
      { eventType: EVALUATION_REPORTED_EVENT_TYPE, lane: "evaluationReportedGraphActivity" },
    ],
  }),
];
