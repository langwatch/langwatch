import { type AnalyticsApi, type AnalyticsServerConfig } from "@langwatch/analytics-contract";
import { keyDoorPrincipalOfRequest } from "@langwatch/api/rest";
import { censusClientOf } from "@langwatch/observability/credential-census";
import { defineProcessModule, type PublishedProcessModule } from "@langwatch/process";
import { defineMigrationStep } from "@langwatch/upgrade/step";

import { AnalyticsModule } from "./app/analytics.app.ts";
import { analyticsChannels } from "./channels/analytics-channels.registry.ts";
import { lwqlReconvergenceEventing } from "./eventing/analytics-lwql-reconvergence.pipeline.ts";
import { analyticsTraceErasureEventing } from "./eventing/analytics-trace-erasure.pipeline.ts";
import { analyticsTraceRemovalHoldsEventing } from "./eventing/analytics-trace-removal-holds.pipeline.ts";
import { analyticsRepositories } from "./repositories/analytics-repositories.registry.ts";
import { ANALYTICS_ID_INDEXES } from "./repositories/clickhouse/clickhouse.analytics-id-indexes.database.ts";
import { keyDoorOfClient } from "./rules/langwatch-ql-key-caller.rules.ts";
import { AnalyticsComparisonWindowService } from "./services/analytics-comparison-window.service.ts";
import { LwqlKeyMapConflictClearTask } from "./tasks/lwql-key-map-conflict-clear.task.ts";
import { analyticsLegacyRest } from "./transport/analytics-legacy.rest.ts";
import { analyticsLwqlTrpcTransport } from "./transport/analytics-lwql.trpc.ts";
import { analyticsRest } from "./transport/analytics.rest.ts";
import { analyticsTrpcTransport } from "./transport/analytics.trpc.ts";
import { queryRest } from "./transport/query.rest.ts";

/**
 * The fan-out collapse moved from the view into the read (ADR-157); only a full converge rewrites
 * a view. Blocking, so every install runs the upgrade, whose `langwatchql` reconciler converges.
 */
export const REPROVISION_LWQL_VIEWS_STEP = defineMigrationStep({
  id: "analytics:reprovision-lwql-shared-row-views",
  kind: "data",
  mode: "blocking",
  description:
    "Makes an install run the upgrade, whose LangWatchQL reconciler re-provisions the views without the in-view shared-row collapse; reads now keep one copy of a team- or organization-level row across projects. Writes nothing itself.",
  // Writes nothing: the run's LangWatchQL reconciler replaces the views (CREATE OR REPLACE).
  run: ({ dryRun }) => Promise.resolve({ dryRun, replacedBy: "langwatchql reconciler" }),
});

export const analyticsProcessModule: PublishedProcessModule<
  "analytics",
  AnalyticsApi,
  AnalyticsServerConfig
> = defineProcessModule("analytics")
  .withRepositories(analyticsRepositories)
  .withChannels(analyticsChannels)
  .withApi(AnalyticsModule)
  .withTransports(
    analyticsRest,
    analyticsLegacyRest,
    queryRest,
    analyticsTrpcTransport,
    analyticsLwqlTrpcTransport,
  )
  // The query door fans the key it authenticated out to the projects it may read; an access
  // token is its person on its bound project.
  .provideMiddlewareContext({
    langWatchQLKeyReach: (request) => keyDoorPrincipalOfRequest(request),
    // Its client, by the identity headers the CLI and MCP servers send: a metric label only.
    langWatchQLKeyDoor: (request) =>
      keyDoorOfClient({ client: censusClientOf((name) => request.headers.get(name)).client }),
  })
  // Worker-hosted: the access-model reconvergence watch (ADR-159) and the key-map row (§9).
  .withEventing(lwqlReconvergenceEventing)
  // Its part of a GDPR erasure: trace's marked chunks, its own evaluation_analytics rows (ADR-217).
  .withEventing(analyticsTraceErasureEventing)
  // Archived, restored or erased traces void their project's cached answers on every replica.
  .withEventing(analyticsTraceRemovalHoldsEventing)
  .withTasks(({ app }) => [LwqlKeyMapConflictClearTask.create({ conflicts: app })])
  .withMigrations(({ app }) => [
    defineMigrationStep({
      id: "analytics:fill-lwql-project-keys",
      kind: "data",
      mode: "background",
      description: "Fills LangWatchQL's key map with every project's key that it lacks.",
      // Level-triggered: a rerun reads the map again and inserts only what is still missing.
      run: ({ dryRun }) => app.fillLwqlProjectKeys({ dryRun }),
    }),
    REPROVISION_LWQL_VIEWS_STEP,
  ])
  .withIdIndexes(ANALYTICS_ID_INDEXES, {
    after: ["evaluation:fill-second-id-indexes"],
    description:
      "Fills the evaluation analytics id index from rows older than its view, then turns the lookup on per ClickHouse target.",
  });

/** Where the window immediately before a requested period begins. */
export function createAnalyticsComparisonWindow(): AnalyticsComparisonWindowService {
  return AnalyticsComparisonWindowService.create();
}
