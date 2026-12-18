import { projectRequestContextOf } from "@langwatch/api/rest";
import type { MonitorApi, MonitorServerConfig } from "@langwatch/monitor-contract";
import { defineProcessModule, type PublishedProcessModule } from "@langwatch/process";

import { MonitorModule } from "./app/monitor.app.ts";
import { monitorAutoPauseEventing } from "./eventing/monitor-auto-pause.pipeline.ts";
import { monitorEvaluatorCleanupEventing } from "./eventing/monitor-evaluator-cleanup.pipeline.ts";
import { monitorLifecycleEventing } from "./eventing/monitor-lifecycle.pipeline.ts";
import { monitorRepositories } from "./repositories/monitor-repositories.registry.ts";
import { createMonitorsRest } from "./transport/monitor.rest.ts";
import { monitorTrpcTransport } from "./transport/monitor.trpc.ts";

export const monitorProcessModule: PublishedProcessModule<
  "monitor",
  MonitorApi,
  MonitorServerConfig
> = defineProcessModule("monitor")
  .withRepositories(monitorRepositories)
  .withApi(MonitorModule)
  .withTransports(createMonitorsRest(), monitorTrpcTransport)
  .provideMiddlewareContext({ projectRequestContext: projectRequestContextOf })
  .withEventing(monitorEvaluatorCleanupEventing)
  .withEventing(monitorAutoPauseEventing)
  .withEventing(monitorLifecycleEventing);
