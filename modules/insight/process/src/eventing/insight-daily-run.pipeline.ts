/**
 * insight_daily_run: one aggregate per person and board, its row, the process that wakes each
 * schedule, the hourly reconcile pass, the audit line of each run and the clean-up after a
 * member or a project is gone. The api and the tasks send; the worker does the rest.
 * @see modules/insight/adrs/004-daily-run.md
 */

import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type RetentionPolicyResolver,
  type StateProjectionStore,
} from "@langwatch/eventing";
import {
  INSIGHT_DAILY_RUN_EVENT_TYPES,
  INSIGHT_DAILY_RUN_LEASE_MS,
  INSIGHT_DAILY_RUN_MAX_ATTEMPTS,
  INSIGHT_DAILY_RUN_PIPELINE_NAME,
  INSIGHT_DAILY_SCHEDULE_AGGREGATE_TYPE,
} from "@langwatch/insight-contract";
import {
  ORGANIZATION_MEMBER_REMOVED_EVENT_TYPE,
  organizationMemberRemovedEventDataSchema,
} from "@langwatch/organization-contract";
import {
  PROJECT_ARCHIVED_EVENT_TYPE,
  projectArchivedEventDataSchema,
} from "@langwatch/project-contract";

import type { InsightModule } from "../app/insight.app.ts";
import type { InsightRepositories } from "../repositories/insight.repositories.ts";
import type { InsightRunInFlightState } from "../rules/insight-run-in-flight.rules.ts";
import type { InsightDailyRunAuditService } from "../services/insight-daily-run-audit.service.ts";
import type { InsightDailyScheduleCleanupService } from "../services/insight-daily-schedule-cleanup.service.ts";
import {
  ConfigureInsightScheduleCommand,
  RecordInsightRunStartedCommand,
  RequestInsightRunCommand,
  RequestInsightScheduleRearmCommand,
  SettleInsightRunCommand,
  TurnOffInsightScheduleCommand,
} from "./insight-daily-run.commands.ts";
import {
  INSIGHT_DAILY_RUN_EVENT_SCHEMAS,
  InsightRunRequestedEventSchema,
  InsightRunSettledEventSchema,
  InsightScheduleConfiguredEventSchema,
  InsightScheduleRearmRequestedEventSchema,
  InsightScheduleTurnedOffEventSchema,
} from "./insight-daily-run.events.ts";
import {
  INSIGHT_DAILY_RUN_INTENT,
  type InsightDailyRunExecutor,
  runBoardIntent,
  runBoardIntentSchema,
} from "./insight-daily-run.intent.ts";
import {
  INITIAL_INSIGHT_DAILY_RUN_STATE,
  INSIGHT_DAILY_RUN_PROCESS_NAME,
  insightDailyRunStateSchema,
  insightRunRequested,
  insightRunSettled,
  insightScheduleConfigured,
  insightScheduleRearmRequested,
  insightScheduleTurnedOff,
  insightScheduleWake,
} from "./insight-daily-run.process.ts";
import {
  INSIGHT_SCHEDULE_RECONCILE_INTENT,
  INSIGHT_SCHEDULE_RECONCILE_LEASE_MS,
  INSIGHT_SCHEDULE_RECONCILE_MAX_ATTEMPTS,
  type InsightDailyScheduleReconciler,
  reconcileSchedulesIntent,
  reconcileSchedulesIntentSchema,
} from "./insight-daily-schedule-reconcile.intent.ts";
import {
  INITIAL_INSIGHT_SCHEDULE_RECONCILE_STATE,
  INSIGHT_SCHEDULE_RECONCILE_INTERVAL_MS,
  INSIGHT_SCHEDULE_RECONCILE_PROCESS_NAME,
  insightScheduleReconcileStateSchema,
  insightScheduleReconcileWake,
} from "./insight-daily-schedule-reconcile.process.ts";
import {
  createInsightDailyScheduleProjection,
  type InsightDailyScheduleState,
} from "./insight-daily-schedule.projection.ts";
import { createInsightRunInFlightProjection } from "./insight-run-in-flight.projection.ts";

interface InsightDailyRunPipelineDeps {
  scheduleStore: StateProjectionStore<InsightDailyScheduleState>;
  runInFlightStore: StateProjectionStore<InsightRunInFlightState>;
  runs: InsightDailyRunExecutor;
  reconcile: InsightDailyScheduleReconciler;
  audit: Pick<InsightDailyRunAuditService, "recordSettled">;
  cleanup: Pick<InsightDailyScheduleCleanupService, "memberRemoved" | "projectArchived">;
  /** Each project's retention, stamped on its daily run event rows. */
  retention: RetentionPolicyResolver;
}

/** A run is a model call that takes minutes: few at once per pod, and no more leased than run. */
const RUNS_AT_ONCE = 2;

const defineInsightDailyRunPipeline = (deps: InsightDailyRunPipelineDeps) =>
  definePipeline({
    name: INSIGHT_DAILY_RUN_PIPELINE_NAME,
    aggregate: defineAggregate({ type: INSIGHT_DAILY_SCHEDULE_AGGREGATE_TYPE }),
  })
    .withEvents(INSIGHT_DAILY_RUN_EVENT_SCHEMAS)
    .withRetention(deps.retention)
    .withPostgresProjection(createInsightDailyScheduleProjection({ store: deps.scheduleStore }))
    .withPostgresProjection(createInsightRunInFlightProjection({ store: deps.runInFlightStore }))
    .withCommand("configureSchedule", ConfigureInsightScheduleCommand)
    .withCommand("turnOffSchedule", TurnOffInsightScheduleCommand)
    .withCommand("requestScheduleRearm", RequestInsightScheduleRearmCommand)
    .withCommand("requestRun", RequestInsightRunCommand)
    // One queue per schedule for both: a lost run's outcome lands before its replacement's start.
    .withCommand("recordRunStarted", RecordInsightRunStartedCommand, { serializeByAggregate: true })
    .withCommand("settleRun", SettleInsightRunCommand, { serializeByAggregate: true })
    // One line per run, in its own lane: a slow audit log holds no run back.
    .withEventSubscriber("dailyRunAudit", {
      events: [INSIGHT_DAILY_RUN_EVENT_TYPES.RUN_SETTLED],
      handler: async (event) => {
        if (event.type !== INSIGHT_DAILY_RUN_EVENT_TYPES.RUN_SETTLED) return;
        await deps.audit.recordSettled({ projectId: String(event.tenantId), run: event.data });
      },
    })
    // Who left and what was archived are organization's and project's facts (§9).
    .withPeerSubscriber("memberRemoved", {
      eventType: ORGANIZATION_MEMBER_REMOVED_EVENT_TYPE,
      data: organizationMemberRemovedEventDataSchema,
      handle: ({ organizationId, userId, occurredAt }) =>
        deps.cleanup.memberRemoved({ organizationId, userId, occurredAt }),
    })
    .withPeerSubscriber("projectArchived", {
      eventType: PROJECT_ARCHIVED_EVENT_TYPE,
      data: projectArchivedEventDataSchema,
      handle: ({ projectId, occurredAt }) =>
        deps.cleanup.projectArchived({ projectId, occurredAt }),
    })
    .withProcessManager(INSIGHT_DAILY_RUN_PROCESS_NAME, (pm) =>
      pm
        .state(insightDailyRunStateSchema, INITIAL_INSIGHT_DAILY_RUN_STATE)
        .intent(INSIGHT_DAILY_RUN_INTENT, runBoardIntentSchema, runBoardIntent({ runs: deps.runs }))
        .on(InsightScheduleConfiguredEventSchema, insightScheduleConfigured)
        .on(InsightScheduleTurnedOffEventSchema, insightScheduleTurnedOff)
        .on(InsightScheduleRearmRequestedEventSchema, insightScheduleRearmRequested)
        .on(InsightRunRequestedEventSchema, insightRunRequested)
        .on(InsightRunSettledEventSchema, insightRunSettled)
        .onWake(insightScheduleWake)
        .outbox({
          maxAttempts: INSIGHT_DAILY_RUN_MAX_ATTEMPTS,
          leaseDurationMs: INSIGHT_DAILY_RUN_LEASE_MS,
          concurrency: RUNS_AT_ONCE,
          batchSize: RUNS_AT_ONCE,
        }),
    )
    .withProcessManager(INSIGHT_SCHEDULE_RECONCILE_PROCESS_NAME, (pm) =>
      pm
        .state(insightScheduleReconcileStateSchema, INITIAL_INSIGHT_SCHEDULE_RECONCILE_STATE)
        .intent(
          INSIGHT_SCHEDULE_RECONCILE_INTENT,
          reconcileSchedulesIntentSchema,
          reconcileSchedulesIntent({ schedules: deps.reconcile }),
        )
        .schedule({ everyMs: INSIGHT_SCHEDULE_RECONCILE_INTERVAL_MS })
        .onWake(insightScheduleReconcileWake)
        .outbox({
          maxAttempts: INSIGHT_SCHEDULE_RECONCILE_MAX_ATTEMPTS,
          leaseDurationMs: INSIGHT_SCHEDULE_RECONCILE_LEASE_MS,
        }),
    )
    .build();

export type InsightDailyRunPipelineDefinition = ReturnType<typeof defineInsightDailyRunPipeline>;

/** The definition `insight_daily_run` registers, built once per module. */
export function buildInsightDailyRunPipeline(
  deps: InsightDailyRunPipelineDeps,
): InsightDailyRunPipelineDefinition {
  return defineInsightDailyRunPipeline(deps);
}

export const insightDailyRunEventing = defineEventingModule({
  pipeline: INSIGHT_DAILY_RUN_PIPELINE_NAME,
  build: ({ app, processStore }: EventingSetup<InsightRepositories, InsightModule>) =>
    app.dailyRunPipeline({ processStore }),
  connect: ({ app, commands }) => app.connectDailyRunCommands(commands),
});
