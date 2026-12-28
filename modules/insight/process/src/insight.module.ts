import { projectRequestContextOf } from "@langwatch/api/rest";
import type { InsightApi } from "@langwatch/insight-contract";
import type { InsightServerConfig } from "@langwatch/insight-contract/config";
import { defineProcessModule, type PublishedProcessModule } from "@langwatch/process";

import { InsightModule } from "./app/insight.app.ts";
import { insightChannels } from "./channels/insight-channels.registry.ts";
import { insightDailyRunEventing } from "./eventing/insight-daily-run.pipeline.ts";
import { insightEventing } from "./eventing/insight.pipeline.ts";
import { insightRepositories } from "./repositories/insight-repositories.registry.ts";
import { InsightDailyRunRequestTask } from "./tasks/insight-daily-run-request.task.ts";
import { insightRest } from "./transport/insight.rest.ts";
import { insightTrpcTransport } from "./transport/insight.trpc.ts";

export const insightProcessModule: PublishedProcessModule<
  "insight",
  InsightApi,
  InsightServerConfig
> = defineProcessModule("insight")
  .withRepositories(insightRepositories)
  .withChannels(insightChannels)
  .withApi(InsightModule)
  .withTransports(insightTrpcTransport, insightRest)
  .provideMiddlewareContext({ projectRequestContext: projectRequestContextOf })
  .withEventing(insightEventing)
  .withEventing(insightDailyRunEventing)
  .withTasks(({ app }) => [InsightDailyRunRequestTask.create({ insights: app })]);
