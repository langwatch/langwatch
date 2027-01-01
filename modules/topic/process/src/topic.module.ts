import { defineProcessModule, type PublishedProcessModule } from "@langwatch/process";
import type { TopicApi } from "@langwatch/topic-contract";
import type { TopicServerConfig } from "@langwatch/topic-contract/config";
import { defineMigrationStep, type MigrationStepCheckpoint } from "@langwatch/upgrade/step";

import { TopicModule } from "./app/topic.app.ts";
import { topicClusteringEventing } from "./eventing/topic-clustering-processing.pipeline.ts";
import { topicRepositories } from "./repositories/topic-repositories.registry.ts";
import { TopicClusteringRunTask } from "./tasks/topic-clustering-run.task.ts";
import { topicTrpcTransport } from "./transport/topic.trpc.ts";

export const topicProcessModule: PublishedProcessModule<"topic", TopicApi, TopicServerConfig> =
  defineProcessModule("topic")
    .withRepositories(topicRepositories)
    .withApi(TopicModule)
    .withTransports(topicTrpcTransport)
    .withEventing(topicClusteringEventing)
    .withTasks(({ app }) => [TopicClusteringRunTask.create({ topics: app })])
    .withMigrations(({ app }) => [
      defineMigrationStep({
        id: "topic:seed-topic-model-history",
        kind: "data",
        mode: "background",
        description:
          "Records each project's existing topics on the topic stream so clustering owns them.",
        needsOldWritersGone: true,
        run: ({ checkpoint, dryRun, signal }) =>
          app.seedTopicModelHistoryStep({ ...resumeOf(checkpoint), dryRun, signal }),
      }),
      defineMigrationStep({
        id: "topic:seed-clustering-schedules",
        kind: "data",
        mode: "background",
        description:
          "Schedules daily topic clustering for every eligible project that has none yet.",
        needsOldWritersGone: true,
        run: ({ checkpoint, dryRun, signal }) =>
          app.seedClusteringSchedulesStep({ ...resumeOf(checkpoint), dryRun, signal }),
      }),
      // Moves a project while its editor flag is on, as it is by default; with the flag turned off
      // the project keeps the daily clustering and its readers read it (ADR-266).
      defineMigrationStep({
        id: "topic:move-daily-to-evaluation",
        kind: "tenant",
        mode: "background",
        tenants: "project",
        title: "Topics move to a topic clustering online evaluation",
        description:
          "Gives each project whose traces got a topic in the last 30 days an enabled daily topic clustering online evaluation, carries its topic names over and writes those 30 days of topics as its history. Any other project keeps its daily clustering and moves once it gets topics.",
        // An older worker would handle the history as new results: alerts, billing, dependents.
        needsOldWritersGone: true,
        requiresOperatorConfirmation: false,
        runsAutomaticallyOnSelfHosted: true,
        enrolledAutomatically: true,
        // A project with no topics in use settles, and moves once it has some.
        migratedIsSteady: true,
        candidateTenants: app.moveCandidates(),
        migrateTenant: (args) => app.moveDailyToEvaluation(args),
      }),
      // Its own id, since the projects an earlier release moved finished the step above.
      defineMigrationStep({
        id: "topic:remove-unused-topic-evaluations",
        kind: "tenant",
        mode: "background",
        tenants: "project",
        title: "Topics evaluations that never had topics are removed",
        description:
          "Removes the Topics online evaluation and its evaluator that the upgrade created for a project whose topics were not in use, only when it never gave a result and no member changed it. One in a project without recent traces, or whose older traces may have been deleted, stays. A project gets a new one once its traces get topics.",
        // An older worker would create the evaluation again.
        needsOldWritersGone: true,
        requiresOperatorConfirmation: false,
        runsAutomaticallyOnSelfHosted: true,
        enrolledAutomatically: true,
        migratedIsSteady: true,
        candidateTenants: app.unusedRemovalCandidates(),
        migrateTenant: (args) => app.removeUnusedTopicEvaluation(args),
      }),
    ]);

/** Resumes after the last project a saved page reached, and saves each clean page. */
function resumeOf(checkpoint: MigrationStepCheckpoint) {
  const afterId = checkpoint.resumeFrom?.["afterId"];
  return {
    afterId: typeof afterId === "string" ? afterId : null,
    onPage: (report: Record<string, unknown>) => checkpoint.save({ report }),
  };
}
