import {
  principalOfCredential,
  projectCredentialOfRequest,
  projectRequestContextOf,
} from "@langwatch/api/rest";
import { defineProcessModule, type PublishedProcessModule } from "@langwatch/process";
import { defineMigrationStep } from "@langwatch/upgrade/step";
import type { WorkflowApi, WorkflowServerConfig } from "@langwatch/workflow-contract";

import { WorkflowModule } from "#app/workflow.app";
import { workflowChannels } from "#channels/workflow-channels.registry";
import { workflowAgentArchiveCascadeEventing } from "#eventing/workflow-agent-archive-cascade.pipeline";
import { workflowLifecycleEventing } from "#eventing/workflow-lifecycle.pipeline";
import { workflowNlpLambdaCleanupEventing } from "#eventing/workflow-nlp-lambda-cleanup.pipeline";
import { workflowProviderSpendEventing } from "#eventing/workflow-provider-spend.pipeline";
import { workflowRepositories } from "#repositories/workflow-repositories.registry";
import { WorkflowCurrentVersionBackfillService } from "#services/workflow-current-version-backfill.service";
import { WorkflowHttpCredentialsBackfillService } from "#services/workflow-http-credentials-backfill.service";
import { WorkflowHttpSecretsService } from "#services/workflow-http-secrets.service";
import { WorkflowProviderUsageReenterTask } from "#tasks/workflow-provider-usage-reenter.task";
import { workflowExecuteSyncRest } from "#transport/workflow-execute-sync.rest";
import { workflowOptimizationTrpcTransport } from "#transport/workflow-optimization.trpc";
import { workflowRunRest } from "#transport/workflow-run.rest";
import { workflowStudioRest } from "#transport/workflow-studio.rest";
import { createWorkflowRest } from "#transport/workflow.rest";
import { workflowTrpcTransport } from "#transport/workflow.trpc";

export const workflowProcessModule: PublishedProcessModule<
  "workflow",
  WorkflowApi,
  WorkflowServerConfig
> = defineProcessModule("workflow")
  .withRepositories(workflowRepositories)
  .withChannels(workflowChannels)
  .withApi(WorkflowModule)
  .withTransports(
    createWorkflowRest(),
    workflowTrpcTransport,
    workflowOptimizationTrpcTransport,
    workflowRunRest,
    workflowStudioRest,
    workflowExecuteSyncRest,
  )
  .withEventing(workflowNlpLambdaCleanupEventing)
  .withEventing(workflowLifecycleEventing)
  .withEventing(workflowAgentArchiveCascadeEventing)
  .withEventing(workflowProviderSpendEventing)
  .withTasks(({ app }) => [
    WorkflowProviderUsageReenterTask.create({
      handOff: { requestWrite: (input) => app.requestProviderUsageWrite(input) },
    }),
  ])
  // Background, after old writers are gone: agent's fields arrive from version_saved (round 20).
  .withMigrations(({ app, dependencies, repositories }) => [
    defineMigrationStep({
      id: "workflow:record-current-version-fields",
      kind: "data",
      mode: "background",
      description: "Records each live workflow's current version with its fields for agent.",
      needsOldWritersGone: true,
      run: async ({ checkpoint, dryRun, signal }) => {
        const resumed = checkpoint.resumeFrom?.afterTenantId;
        return WorkflowCurrentVersionBackfillService.create({
          workflows: repositories.workflows,
          versions: app,
        }).recordLiveWorkflows({
          dryRun,
          signal,
          afterTenantId: typeof resumed === "string" ? resumed : null,
          onTenantDone: ({ tenantId, report }) =>
            checkpoint.save({ report: { afterTenantId: tenantId, ...report } }),
        });
      },
    }),
    defineMigrationStep({
      id: "workflow:move-http-credentials-to-secrets",
      kind: "data",
      mode: "background",
      description: "Stores credentials typed into workflow HTTP nodes as project secrets.",
      needsOldWritersGone: true,
      run: async ({ checkpoint, dryRun, signal }) => {
        const resumed = checkpoint.resumeFrom?.afterProjectId;
        return WorkflowHttpCredentialsBackfillService.create({
          workflows: repositories.workflows,
          httpSecrets: WorkflowHttpSecretsService.create(dependencies.secrets),
        }).moveLiterals({
          dryRun,
          signal,
          afterProjectId: typeof resumed === "string" ? resumed : null,
          onProjectDone: (report) => checkpoint.save({ report }),
        });
      },
    }),
  ])
  .provideMiddlewareContext({
    projectRequestContext: projectRequestContextOf,
    workflowRunCallerKey: (request) => {
      const principal = principalOfCredential(projectCredentialOfRequest(request));
      return principal?.type === "apiKey" ? principal.id : null;
    },
  });
