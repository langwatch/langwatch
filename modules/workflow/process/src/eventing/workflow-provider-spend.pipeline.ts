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
  type EventingCommands,
  type EventingSetup,
  type Projection,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";

import type { WorkflowModule } from "../app/workflow.app.ts";
import type { WorkflowRepositories } from "../repositories/workflow-repositories.registry.ts";
import type {
  WorkflowProviderSpendService,
  WorkflowProviderUsageHandOff,
} from "../services/workflow-provider-spend.service.ts";
import { RequestProviderUsageWriteCommand } from "./workflow-provider-spend.commands.ts";
import {
  type ProviderUsageWriteRequest,
  type ProviderUsageWriteRequestedEvent,
  providerUsageWriteRequestedEventSchema,
  providerUsageWriteRequestSchema,
  WORKFLOW_PROVIDER_SPEND_PIPELINE_NAME,
  WORKFLOW_PROVIDER_USAGE_AGGREGATE_TYPE,
  workflowProviderUsageEntrySchema,
} from "./workflow-provider-spend.events.ts";
import {
  onProviderUsageWriteRequested,
  WORKFLOW_PROVIDER_SPEND_INITIAL_STATE,
  WORKFLOW_PROVIDER_SPEND_MAX_ATTEMPTS,
  WORKFLOW_PROVIDER_SPEND_PROCESS_NAME,
  workflowProviderSpendRetryDelayMs,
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
          maxAttempts: WORKFLOW_PROVIDER_SPEND_MAX_ATTEMPTS,
          retryDelayMs: workflowProviderSpendRetryDelayMs,
          concurrency: 4,
        }),
    )
    .build();
}

/** The run's hand-off, bound to the pipeline's sender once it registers; unbound, it refuses. */
export class WorkflowProviderSpendHandOff implements WorkflowProviderUsageHandOff {
  static create(): WorkflowProviderSpendHandOff {
    return new WorkflowProviderSpendHandOff();
  }

  #commands: EventingCommands<WorkflowProviderSpendPipeline> | undefined;

  private constructor() {}

  connect(commands: EventingCommands<WorkflowProviderSpendPipeline>): void {
    this.#commands = commands;
  }

  async requestWrite({
    entry,
  }: Parameters<WorkflowProviderUsageHandOff["requestWrite"]>[0]): Promise<void> {
    const commands = this.#commands;
    if (!commands)
      throw new Error("workflow_provider_spend pipeline senders are not connected yet");
    const parsed = workflowProviderUsageEntrySchema.parse(entry);
    await commands.requestProviderUsageWrite.send({
      tenantId: parsed.projectId,
      occurredAt: parsed.occurredAt,
      entry: parsed,
    });
  }
}

export const workflowProviderSpendEventing = defineEventingModule({
  pipeline: WORKFLOW_PROVIDER_SPEND_PIPELINE_NAME,
  build: ({ app }: EventingSetup<WorkflowRepositories, WorkflowModule>) =>
    app.providerSpendPipeline(),
  connect: ({ app, commands }) => app.connectProviderSpendCommands(commands),
});
