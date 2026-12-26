import { ClientAddress } from "@langwatch/api/policy";
import {
  credentialPrincipalOfToken,
  projectCredentialOfRequest,
  projectRequestContextOf,
} from "@langwatch/api/rest";
import type { AutomationApi, AutomationServerConfig } from "@langwatch/automation-contract";
import { defineProcessModule, type PublishedProcessModule } from "@langwatch/process";
import { defineMigrationStep, type MigrationStepRun } from "@langwatch/upgrade/step";

import { AutomationModule } from "./app/automation.app.ts";
import { automationChannels } from "./channels/automation-channels.registry.ts";
import { automationMicrobatchEventing } from "./eventing/automation-microbatch.pipeline.ts";
import { automationTraceErasureEventing } from "./eventing/automation-trace-erasure.pipeline.ts";
import { automationsEventing } from "./eventing/automations.pipeline.ts";
import { slackClaimReconcileCursorSchema } from "./features/slack/services/automation-slack-claim-reconcile.service.ts";
import { automationRepositories } from "./repositories/automation-repositories.registry.ts";
import { triggerJsonTextCheckpointSchema } from "./services/trigger-json-text-unwrap.service.ts";
import { triggerQueryMigrationCheckpointSchema } from "./services/trigger-query-migration.service.ts";
import { SlackAlertTask } from "./tasks/slack-alert.task.ts";
import { createAutomationRest } from "./transport/automation.rest.ts";
import { automationTrpcTransport } from "./transport/automation.trpc.ts";
import { emailSuppressionTrpcTransport } from "./transport/email-suppression.trpc.ts";
import { slackAutomationRest } from "./transport/slack-trigger.rest.ts";
import { unsubscribeRest } from "./transport/unsubscribe.rest.ts";

export const automationProcessModule: PublishedProcessModule<
  "automation",
  AutomationApi,
  AutomationServerConfig
> = defineProcessModule("automation")
  .withRepositories(automationRepositories)
  .withChannels(automationChannels)
  .withApi(AutomationModule)
  .withTransports(
    createAutomationRest(),
    automationTrpcTransport,
    emailSuppressionTrpcTransport,
    slackAutomationRest,
    unsubscribeRest,
  )
  .provideMiddlewareContext({
    projectRequestContext: projectRequestContextOf,
    automationRestCredential: (request) =>
      credentialPrincipalOfToken(projectCredentialOfRequest(request)),
    unsubscribeCallerAddress: (request) => ClientAddress.resolvedFor(request) ?? null,
  })
  .withTasks(({ config }) => [SlackAlertTask.create({ baseHost: config.publicBaseUrl ?? "" })])
  .withMigrations(({ app }) => {
    const slack = app.slackConnectionMigration();
    const run: MigrationStepRun = async ({ dryRun }) =>
      dryRun ? { dryRun: true } : app.reconcileReportSchedules();
    const description =
      "Gives every active report automation its schedule; reports already scheduled or paused are left alone.";
    return [
      // Was ops-held as "automations-slack-connections"; ops copies its finished tenants (S6-COPY).
      defineMigrationStep({
        id: "automation:import-slack-connections",
        kind: "tenant",
        mode: "background",
        tenants: "organization",
        title: slack.title,
        description: slack.description,
        requiresOperatorConfirmation: slack.requiresOperatorConfirmation,
        runsAutomaticallyOnSelfHosted: slack.runsAutomaticallyOnSelfHosted,
        enrolledAutomatically: slack.enrolledAutomatically,
        migrateTenant: (args) => slack.migrateTenant(args),
      }),
      defineMigrationStep({
        id: "automation:reconcile-report-schedules",
        kind: "data",
        mode: "background",
        description,
        run,
      }),
      defineMigrationStep({
        id: "automation:reconcile-report-schedules-after-rollout",
        kind: "data",
        mode: "background",
        description: `${description} Runs again once older images stop serving.`,
        // An older image creates reports without a schedule process: run again once none serves.
        needsOldWritersGone: true,
        run,
      }),
      defineMigrationStep({
        id: "automation:reconcile-slack-claims",
        kind: "data",
        mode: "background",
        description:
          "Claims each active Slack automation's connection and releases claims no active automation holds.",
        // An older image saves Slack automations without claiming: run once none serves.
        needsOldWritersGone: true,
        run: async ({ checkpoint, dryRun, signal }) => {
          const resumed = slackClaimReconcileCursorSchema.safeParse(checkpoint.resumeFrom);
          const counts = await app.reconcileSlackClaims({
            from: resumed.success ? resumed.data : undefined,
            dryRun,
            signal,
            onPage: ({ cursor }) =>
              dryRun ? Promise.resolve() : checkpoint.save({ report: cursor }),
          });
          return { ...counts, dryRun };
        },
      }),
      defineMigrationStep({
        id: "automation:unwrap-trigger-json-text",
        kind: "data",
        mode: "background",
        description:
          "Rewrites automation filters and action settings an earlier release saved as quoted JSON text into JSON objects; text that is not a JSON object is left as it is.",
        // An older image still saves these columns as text: run once none serves.
        needsOldWritersGone: true,
        run: async ({ checkpoint, dryRun, signal }) => {
          const resumed = triggerJsonTextCheckpointSchema.safeParse(checkpoint.resumeFrom);
          const counts = await app.unwrapTriggerJsonText({
            ...(resumed.success ? { from: resumed.data } : {}),
            dryRun,
            signal,
            onPage: (report) => checkpoint.save({ report }),
          });
          return { ...counts, dryRun };
        },
      }),
      defineMigrationStep({
        id: "automation:triggers-to-queries",
        kind: "data",
        mode: "background",
        description:
          "Gives each trace automation a statement equal to its filter, only where the two are proven to match the same traces; the rest stay on their filter and are listed in the report with the reason.",
        // An older image edits filters without the statement and matches by a stale one (ADR-258).
        needsOldWritersGone: true,
        after: ["automation:unwrap-trigger-json-text"],
        run: async ({ checkpoint, dryRun, signal }) => {
          const resumed = triggerQueryMigrationCheckpointSchema.safeParse(checkpoint.resumeFrom);
          const counts = await app.migrateTriggersToQueries({
            ...(resumed.success ? { from: resumed.data } : {}),
            dryRun,
            signal,
            onPage: (report) => checkpoint.save({ report }),
          });
          return { ...counts, dryRun };
        },
      }),
    ];
  })
  .withEventing(automationsEventing)
  .withEventing(automationMicrobatchEventing)
  .withEventing(automationTraceErasureEventing);
