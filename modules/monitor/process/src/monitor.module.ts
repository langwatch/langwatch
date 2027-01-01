import { projectRequestContextOf } from "@langwatch/api/rest";
import type { MonitorApi, MonitorServerConfig } from "@langwatch/monitor-contract";
import { defineProcessModule, type PublishedProcessModule } from "@langwatch/process";
import { defineMigrationStep } from "@langwatch/upgrade/step";

import { MonitorModule } from "./app/monitor.app.ts";
import { monitorChannels } from "./channels/monitor-channels.registry.ts";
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
  .withChannels(monitorChannels)
  .withApi(MonitorModule)
  .withTransports(createMonitorsRest(), monitorTrpcTransport)
  .provideMiddlewareContext({ projectRequestContext: projectRequestContextOf })
  .withEventing(monitorEvaluatorCleanupEventing)
  .withEventing(monitorAutoPauseEventing)
  .withEventing(monitorLifecycleEventing)
  .withMigrations(({ app }) => [
    // Every organization moves by itself; on Cloud a project waits while its editor flag is off.
    defineMigrationStep({
      id: "monitor:move-to-queries",
      kind: "tenant",
      mode: "background",
      tenants: "organization",
      title: "Online evaluations move to LangWatch engines and queries",
      description:
        "Moves each online evaluation's evaluator onto a LangWatch engine and gives each trace-level one, and each conversation-level one with a supported idle timeout, the query that judges the same items, its conditions still applied after the match. Each is kept on or off as it was, PII detection too.",
      // An older image ignores kept conditions and leaves a stale query on a level edit (ADR-274).
      needsOldWritersGone: true,
      requiresOperatorConfirmation: false,
      runsAutomaticallyOnSelfHosted: true,
      enrolledAutomatically: true,
      // An evaluator waiting on a licence, model or release settles its organization (ADR-274).
      migratedIsSteady: true,
      reopensForNewProject: true,
      migrateTenant: (args) => app.moveTenantToQueries(args),
    }),
    // Its own id, so an organization that finished the engine move before still gets it (ADR-286).
    defineMigrationStep({
      id: "monitor:move-retired-evaluators",
      kind: "tenant",
      mode: "background",
      tenants: "organization",
      title: "Language detection checks move to a judge you can edit",
      description:
        "Gives each saved evaluator of a retired id, language detection first, one new version that asks a decision model the same question, with the language its own settings or its online evaluations name. An online evaluation that is off stays off.",
      // An older image can save the retired id again after the pass.
      needsOldWritersGone: true,
      requiresOperatorConfirmation: false,
      runsAutomaticallyOnSelfHosted: true,
      enrolledAutomatically: true,
      migratedIsSteady: true,
      reopensForNewProject: true,
      migrateTenant: (args) => app.moveTenantRetiredEvaluators(args),
    }),
    // Its own id again, for an organization that finished the step above (ADR-288).
    defineMigrationStep({
      id: "monitor:move-dropped-evaluators",
      kind: "tenant",
      mode: "background",
      tenants: "organization",
      title: "Older built-in checks move to a judge you can edit",
      description:
        "Gives each saved evaluator of an id retired since, such as off topic, competitors, sentiment, similarity or Azure Content Safety, one new version that asks a decision model the same question. An online evaluation of an Azure or OpenAI moderation check that never had its keys, and so never judged anything, is switched off.",
      // An older image can save the retired ids again after the pass.
      needsOldWritersGone: true,
      requiresOperatorConfirmation: false,
      runsAutomaticallyOnSelfHosted: true,
      enrolledAutomatically: true,
      migratedIsSteady: true,
      reopensForNewProject: true,
      migrateTenant: (args) => app.moveTenantRetiredEvaluators(args),
    }),
  ]);
