import type {
  DataRetentionApi,
  DataRetentionServerConfig,
} from "@langwatch/data-retention-contract";
import { defineProcessModule, type PublishedProcessModule } from "@langwatch/process";
import { defineMigrationStep } from "@langwatch/upgrade/step";

import { DataRetentionModule } from "./app/data-retention.app.ts";
import { dataRetentionFactsEventing } from "./eventing/data-retention-facts.pipeline.ts";
import { dataRetentionSeatPolicyEventing } from "./eventing/data-retention-seat-policy.pipeline.ts";
import { retentionDriftEventing } from "./eventing/retention-drift.pipeline.ts";
import { retentionExtensionEventing } from "./eventing/retention-extension.pipeline.ts";
import { retentionStorageReportEventing } from "./eventing/retention-storage-report.pipeline.ts";
import { dataRetentionRepositories } from "./repositories/data-retention-repositories.registry.ts";
import { EventLogKeepForeverService } from "./services/event-log-keep-forever.service.ts";
import { GrowthIncludedRetentionService } from "./services/growth-included-retention.service.ts";
import { RetentionChangeHistoryService } from "./services/retention-change-history.service.ts";
import { StoredRetentionHoldService } from "./services/stored-retention-hold.service.ts";
import { RetentionDriftCheckTask } from "./tasks/retention-drift-check.task.ts";
import { RetentionStorageReportTask } from "./tasks/retention-storage-report.task.ts";
import { StoredRetentionRepairTask } from "./tasks/stored-retention-repair.task.ts";
import { dataRetentionTrpcTransport } from "./transport/data-retention.trpc.ts";

export const dataRetentionProcessModule: PublishedProcessModule<
  "data-retention",
  DataRetentionApi,
  DataRetentionServerConfig
> = defineProcessModule("data-retention")
  .withRepositories(dataRetentionRepositories)
  .withApi(DataRetentionModule)
  .withTransports(dataRetentionTrpcTransport)
  .withEventing(dataRetentionSeatPolicyEventing)
  .withEventing(dataRetentionFactsEventing)
  .withEventing(retentionExtensionEventing)
  .withEventing(retentionStorageReportEventing)
  .withEventing(retentionDriftEventing)
  .withTasks(({ app }) => [
    RetentionStorageReportTask.create({ requests: app }),
    RetentionDriftCheckTask.create({ requests: app }),
    StoredRetentionRepairTask.create({ repairs: app }),
  ])
  .withMigrations(({ dependencies, repositories }) => [
    defineMigrationStep({
      id: "data-retention:keep-control-plane-events-forever",
      kind: "data",
      mode: "background",
      description:
        "Keeps every event that is not customer telemetry forever, including those already stamped to expire.",
      needsOldWritersGone: true,
      run: ({ checkpoint, dryRun, signal }) => {
        const resumed = checkpoint.resumeFrom?.done;
        return EventLogKeepForeverService.create({
          retroactive: repositories.retroactive,
        }).keepIndefiniteEventsForever({
          dryRun,
          signal,
          done: Array.isArray(resumed) ? resumed.filter((name) => typeof name === "string") : [],
          onTargetDone: (progress) => checkpoint.save({ report: progress }),
        });
      },
    }),
    defineMigrationStep({
      id: "data-retention:growth-included-storage-for-existing-plans",
      kind: "tenant",
      mode: "background",
      tenants: "organization",
      title: "Storage time of existing Growth plans",
      description:
        "Gives organizations on a paid Growth subscription the 90 days of storage the plan includes, unless they chose their own storage time. Saves the setting and rewrites no stored data.",
      requiresOperatorConfirmation: false,
      runsAutomaticallyOnSelfHosted: false,
      enrolledAutomatically: true,
      // An older worker would still start a new Growth plan on a shorter time.
      needsOldWritersGone: true,
      migrateTenant: (args) =>
        GrowthIncludedRetentionService.create({
          billing: dependencies.billing,
          entitlement: dependencies.entitlement,
          history: RetentionChangeHistoryService.create({ auditLog: dependencies.auditLog }),
          hold: StoredRetentionHoldService.create({
            featureFlags: dependencies.featureFlags,
            targets: repositories.retroactive,
          }),
          repositories,
        }).migrateTenant(args),
    }),
  ]);
