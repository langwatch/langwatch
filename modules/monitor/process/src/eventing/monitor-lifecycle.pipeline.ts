import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
} from "@langwatch/eventing";
import {
  MONITOR_AGGREGATE_TYPE,
  MONITOR_LIFECYCLE_PIPELINE_NAME,
} from "@langwatch/monitor-contract";

import type { MonitorModule } from "../app/monitor.app.ts";
import type { MonitorRepositories } from "../repositories/monitor.repositories.ts";
import {
  monitorDeletedEventSchema,
  monitorReplicatedEventSchema,
  RecordMonitorDeletedCommand,
  RecordMonitorReplicatedCommand,
} from "./monitor-lifecycle.commands.ts";

/**
 * monitor_lifecycle: monitor records that a monitor was deleted or replicated; automation
 * removes or copies the evaluation's follow-up actions from its own side (§9).
 * Specs: monitor-deleted-fact.feature, monitor-replicated-fact.feature
 */
function buildMonitorLifecyclePipeline() {
  return definePipeline({
    name: MONITOR_LIFECYCLE_PIPELINE_NAME,
    aggregate: defineAggregate({ type: MONITOR_AGGREGATE_TYPE }),
  })
    .withEvents([monitorDeletedEventSchema, monitorReplicatedEventSchema])
    .withCommand("recordMonitorDeleted", RecordMonitorDeletedCommand)
    .withCommand("recordMonitorReplicated", RecordMonitorReplicatedCommand)
    .build();
}

export const monitorLifecycleEventing = defineEventingModule({
  pipeline: MONITOR_LIFECYCLE_PIPELINE_NAME,
  build: (_setup: EventingSetup<MonitorRepositories, MonitorModule>) =>
    buildMonitorLifecyclePipeline(),
  connect: ({ app, commands }) => app.connectLifecycle(commands),
});
