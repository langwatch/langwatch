import {
  principalOfCredential,
  projectCredentialOfRequest,
  projectRequestContextOf,
} from "@langwatch/api/rest";
import { defineProcessModule, type PublishedProcessModule } from "@langwatch/process";
import type { ScenarioApi, ScenarioServerConfig } from "@langwatch/scenario-contract";
import { defineMigrationStep } from "@langwatch/upgrade/step";

import { ScenarioModule } from "./app/scenario.app.ts";
import { scenarioChannels } from "./channels/scenario-channels.registry.ts";
import { scenarioLifecycleEventing } from "./eventing/scenario-lifecycle.pipeline.ts";
import { scenarioTraceErasureEventing } from "./eventing/scenario-trace-erasure.pipeline.ts";
import { simulationProcessingEventing } from "./eventing/simulation-processing.pipeline.ts";
import {
  SCENARIO_ID_INDEXES,
  SCENARIO_SECOND_ID_INDEXES,
} from "./repositories/clickhouse/clickhouse.scenario-id-indexes.database.ts";
import { scenarioRepositories } from "./repositories/scenario-repositories.registry.ts";
import { RunMetricsRecomputeService } from "./services/run-metrics-recompute.service.ts";
import { SimulationStoredErrorRedactionService } from "./services/simulation-stored-error-redaction.service.ts";
import { StalledRunsBackfillService } from "./services/stalled-runs-backfill.service.ts";
import { RunMetricsRecomputeTask } from "./tasks/run-metrics-recompute.task.ts";
import { ScenarioRedactStoredErrorsTask } from "./tasks/scenario-redact-stored-errors.task.ts";
import { judgePreviewRest } from "./transport/judge-preview.rest.ts";
import { scenarioAgentTestRest } from "./transport/scenario-agent-test.rest.ts";
import { scenarioEventsRest } from "./transport/scenario-event.rest.ts";
import { scenarioGenerateRest } from "./transport/scenario-generate.rest.ts";
import { scenarioRunExportRest } from "./transport/scenario-run-export.rest.ts";
import { createScenarioVoiceMediaDoor } from "./transport/scenario-voice-media.ws.ts";
import { scenarioVoiceRest } from "./transport/scenario-voice.rest.ts";
import { createScenarioRest } from "./transport/scenario.rest.ts";
import { scenarioTrpcTransport } from "./transport/scenario.trpc.ts";
import { createSimulationRunsRest } from "./transport/simulation-run.rest.ts";

/** `scenarios.*`: repositories, the app, its tRPC namespace and REST families. */
export const scenarioProcessModule: PublishedProcessModule<
  "scenario",
  ScenarioApi,
  ScenarioServerConfig
> = defineProcessModule("scenario")
  .withRepositories(scenarioRepositories)
  .withChannels(scenarioChannels)
  .withApi(ScenarioModule)
  .withTransports(
    createScenarioRest(),
    createSimulationRunsRest(),
    createScenarioVoiceMediaDoor(),
    judgePreviewRest,
    scenarioAgentTestRest,
    scenarioEventsRest,
    scenarioGenerateRest,
    scenarioRunExportRest,
    scenarioVoiceRest,
    scenarioTrpcTransport,
  )
  // The surface header a write declares itself through, and the credential the project door
  // resolved for an agent test run or a run's events - nothing a process collaborator answers.
  .provideMiddlewareContext({
    projectRequestContext: projectRequestContextOf,
    scenarioRestSurface: (request) => request.headers.get("x-langwatch-surface"),
    agentTestCallerKey: (request) => {
      const principal = principalOfCredential(projectCredentialOfRequest(request));
      return principal?.type === "apiKey" ? principal.id : null;
    },
    // A legacy project key has no principal; it is still a reporter, never an unknown one.
    scenarioEventReporter: (request) =>
      principalOfCredential(projectCredentialOfRequest(request)) ?? {
        type: "legacyProjectKey" as const,
      },
  })
  .withEventing(scenarioLifecycleEventing)
  .withEventing(simulationProcessingEventing)
  // Its part of a GDPR erasure: a run that produced an erased trace goes whole (ADR-217).
  .withEventing(scenarioTraceErasureEventing)
  .withMigrations(({ repositories, dependencies, app }) => [
    defineMigrationStep({
      id: "scenario:close-stalled-runs",
      kind: "data",
      mode: "background",
      description: "Closes historical simulation runs that never received a terminal event.",
      needsOldWritersGone: true,
      run: ({ dryRun }) =>
        StalledRunsBackfillService.create({
          finder: repositories.stalledRuns,
          execution: app,
        }).backfill({ dryRun }),
    }),
    defineMigrationStep({
      id: "scenario:redact-stored-evaluator-errors",
      kind: "data",
      mode: "background",
      description:
        "Replaces API keys and tokens quoted in stored scenario run and judge errors with [redacted].",
      needsOldWritersGone: true,
      run: ({ checkpoint, dryRun, signal }) =>
        SimulationStoredErrorRedactionService.create({
          storedErrors: repositories.storedErrors,
          traces: dependencies.traces,
        }).redact({
          dryRun,
          signal,
          resumeFrom: checkpoint.resumeFrom,
          save: (report) => checkpoint.save({ report }),
        }),
    }),
  ])
  .withTasks(({ app, repositories, dependencies }) => [
    RunMetricsRecomputeTask.create({
      recompute: RunMetricsRecomputeService.create({
        runs: repositories.simulationRunProcessing.runStateStore({
          defaultRetentionDays: () => dependencies.retention.getPlatformDefaultRetentionDays(),
        }),
        traces: dependencies.traces,
        metrics: app,
      }),
    }),
    ScenarioRedactStoredErrorsTask.create({
      redaction: SimulationStoredErrorRedactionService.create({
        storedErrors: repositories.storedErrors,
        traces: dependencies.traces,
      }),
      projects: dependencies.projects,
    }),
  ])
  .withIdIndexes(SCENARIO_ID_INDEXES, {
    after: ["experiment:fill-second-id-indexes"],
    description:
      "Fills the id index of simulation runs from older rows, then marks them ready on each ClickHouse target.",
  })
  .withIdIndexes(SCENARIO_SECOND_ID_INDEXES, {
    step: "fill-second-id-indexes",
    after: ["scenario:fill-id-indexes"],
    description:
      "Fills the second id indexes of simulation runs (by batch run id, by scenario set id) from older rows, then marks them ready on each ClickHouse target.",
  });
