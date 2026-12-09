/**
 * Usage the ledger did not take on the run's own write: the run hands it over as a command, the
 * worker writes it through the outbox with backoff, and one that never lands ends dead.
 * Spec: modules/workflow/specs/workflow-provider-spend.feature
 */
import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type CommandEnvelope,
  type EventingSetup,
  type Projection,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";
import {
  PROVIDER_USAGE_RETRY_MAX_ATTEMPTS,
  providerUsageRetryDelayMs,
} from "@langwatch/gateway-contract";

import type { WorkflowModule } from "../app/workflow.app.ts";
import type { WorkflowRepositories } from "../repositories/workflow-repositories.registry.ts";
import type { WorkflowProviderSpendService } from "../services/workflow-provider-spend.service.ts";
import { RequestProviderUsageWriteCommand } from "./workflow-provider-spend.commands.ts";
import {
  type ProviderUsageWriteRequest,
  type ProviderUsageWriteRequestedEvent,
  providerUsageWriteRequestedEventSchema,
  providerUsageWriteRequestSchema,
  WORKFLOW_PROVIDER_SPEND_PIPELINE_NAME,
  WORKFLOW_PROVIDER_USAGE_AGGREGATE_TYPE,
} from "./workflow-provider-spend.events.ts";
import {
  onProviderUsageWriteRequested,
  WORKFLOW_PROVIDER_SPEND_INITIAL_STATE,
  WORKFLOW_PROVIDER_SPEND_PROCESS_NAME,
  workflowProviderSpendStateSchema,
  WRITE_PROVIDER_USAGE_INTENT,
} from "./workflow-provider-spend.process.ts";

export type WorkflowProviderSpendPipeline = StaticPipelineDefinition<
  ProviderUsageWriteRequestedEvent,
  Record<string, Projection>,
  { name: "requestProviderUsageWrite"; payload: ProviderUsageWriteRequest & CommandEnvelope }
>;

export function buildWorkflowProviderSpendPipeline({
  ledger,
}: {
  ledger: Pick<WorkflowProviderSpendService, "writeHandedOff">;
}): WorkflowProviderSpendPipeline {
  return definePipeline({
    name: WORKFLOW_PROVIDER_SPEND_PIPELINE_NAME,
    aggregate: defineAggregate({ type: WORKFLOW_PROVIDER_USAGE_AGGREGATE_TYPE }),
  })
    .withEvents([providerUsageWriteRequestedEventSchema])
    .withCommand("requestProviderUsageWrite", RequestProviderUsageWriteCommand)
    .withProcessManager(WORKFLOW_PROVIDER_SPEND_PROCESS_NAME, (pm) =>
      pm
        .state(workflowProviderSpendStateSchema, WORKFLOW_PROVIDER_SPEND_INITIAL_STATE)
        .intent(WRITE_PROVIDER_USAGE_INTENT, providerUsageWriteRequestSchema, ({ entry }) =>
          ledger.writeHandedOff({ entry }),
        )
        .on(providerUsageWriteRequestedEventSchema, onProviderUsageWriteRequested)
        .outbox({
          maxAttempts: PROVIDER_USAGE_RETRY_MAX_ATTEMPTS,
          retryDelayMs: providerUsageRetryDelayMs,
          concurrency: 4,
        }),
    )
    .build();
}

export const workflowProviderSpendEventing = defineEventingModule({
  pipeline: WORKFLOW_PROVIDER_SPEND_PIPELINE_NAME,
  build: ({ app }: EventingSetup<WorkflowRepositories, WorkflowModule>) =>
    app.providerSpendPipeline(),
  connect: ({ app, commands }) => app.connectProviderSpendCommands(commands),
});
