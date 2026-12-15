import type { EventingCommands } from "@langwatch/eventing";

import { workflowProviderUsageEntrySchema } from "../eventing/workflow-provider-spend.events.ts";
import type { WorkflowProviderSpendPipeline } from "../eventing/workflow-provider-spend.pipeline.ts";
import type { WorkflowProviderUsageHandOff } from "./workflow-provider-spend.service.ts";

/** The run's hand-off, bound to the pipeline's sender once it registers; unbound, it refuses. */
export class WorkflowProviderSpendHandOffService implements WorkflowProviderUsageHandOff {
  static create(): WorkflowProviderSpendHandOffService {
    return new WorkflowProviderSpendHandOffService();
  }

  #commands: EventingCommands<WorkflowProviderSpendPipeline> | undefined;

  private constructor() {}

  connect(commands: EventingCommands<WorkflowProviderSpendPipeline>): void {
    this.#commands = commands;
  }

  /** Queues one usage under its request id; the same id queued again is one event. */
  async requestWrite({
    entry,
  }: Parameters<WorkflowProviderUsageHandOff["requestWrite"]>[0]): Promise<void> {
    const commands = this.#commands;
    if (!commands) {
      throw new Error("workflow_provider_spend pipeline senders are not connected yet");
    }
    const parsed = workflowProviderUsageEntrySchema.parse(entry);
    await commands.requestProviderUsageWrite.send({
      tenantId: parsed.projectId,
      occurredAt: parsed.occurredAt,
      entry: parsed,
    });
  }
}
