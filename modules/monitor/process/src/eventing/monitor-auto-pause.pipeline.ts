import {
  EVALUATION_MONITOR_ERROR_RATE_EXCEEDED_EVENT_TYPE,
  EVALUATION_MONITOR_QUERY_REFUSED_EVENT_TYPE,
  EVALUATION_ONLINE_EVALUATION_CAPPED_EVENT_TYPE,
  EVALUATION_ONLINE_EVALUATION_RESUMED_EVENT_TYPE,
  evaluationMonitorErrorRateExceededEventDataSchema,
  evaluationMonitorQueryRefusedEventDataSchema,
  evaluationOnlineEvaluationCappedEventDataSchema,
  evaluationOnlineEvaluationResumedEventDataSchema,
} from "@langwatch/evaluation-contract";
/**
 * Monitor pauses a monitor whose evaluations mostly errored or whose query is refused, and marks
 * one that reached its daily cap, from its own side (§9), so evaluation never writes a monitor.
 * Specs: modules/monitor/specs/monitor-auto-pause.feature, monitor-daily-cap.feature
 */
import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";

import type { MonitorModule } from "../app/monitor.app.ts";
import type { MonitorRepositories } from "../repositories/monitor.repositories.ts";
import type { MonitorAutoPauseService } from "../services/monitor-auto-pause.service.ts";
import type { MonitorDailyCapService } from "../services/monitor-daily-cap.service.ts";

const MONITOR_AUTO_PAUSE_PIPELINE_NAME = "monitor_auto_pause" as const;

export type MonitorAutoPausePipeline = StaticPipelineDefinition<never>;

export function buildMonitorAutoPausePipeline({
  autoPause,
  dailyCap,
}: {
  autoPause: Pick<MonitorAutoPauseService, "pauseFailing" | "pauseRefused">;
  dailyCap: Pick<MonitorDailyCapService, "markCapped" | "clearCapped">;
}): MonitorAutoPausePipeline {
  return (
    definePipeline({
      name: MONITOR_AUTO_PAUSE_PIPELINE_NAME,
      // `global`: monitor appends no events of its own here; it only reacts to evaluation's.
      aggregate: defineAggregate({ type: "global" }),
    })
      .withEvents([])
      // A conditional update on the revision pauses; only the delivery that applied it emails.
      .withPeerSubscriber("monitorErrorRateExceeded", {
        eventType: EVALUATION_MONITOR_ERROR_RATE_EXCEEDED_EVENT_TYPE,
        data: evaluationMonitorErrorRateExceededEventDataSchema,
        options: {
          deduplication: {
            makeId: (event) =>
              `monitor-error-rate-exceeded:${event.tenantId}:${String(event.aggregateId)}`,
            ttlMs: 60 * 60 * 1000,
          },
        },
        handle: (fact) => autoPause.pauseFailing(fact),
      })
      // The revision's conditional update makes a repeated fact pause and email once.
      .withPeerSubscriber("monitorQueryRefused", {
        eventType: EVALUATION_MONITOR_QUERY_REFUSED_EVENT_TYPE,
        data: evaluationMonitorQueryRefusedEventDataSchema,
        handle: (fact) => autoPause.pauseRefused(fact),
      })
      // A monitor that reached its daily cap reads as capped until the next UTC midnight.
      .withPeerSubscriber("onlineEvaluationCapped", {
        eventType: EVALUATION_ONLINE_EVALUATION_CAPPED_EVENT_TYPE,
        data: evaluationOnlineEvaluationCappedEventDataSchema,
        handle: (fact) => dailyCap.markCapped(fact),
      })
      .withPeerSubscriber("onlineEvaluationResumed", {
        eventType: EVALUATION_ONLINE_EVALUATION_RESUMED_EVENT_TYPE,
        data: evaluationOnlineEvaluationResumedEventDataSchema,
        handle: (fact) => dailyCap.clearCapped(fact),
      })
      .build()
  );
}

export const monitorAutoPauseEventing = defineEventingModule({
  pipeline: MONITOR_AUTO_PAUSE_PIPELINE_NAME,
  build: ({ app }: EventingSetup<MonitorRepositories, MonitorModule>) => app.autoPausePipeline(),
});
