import type { EventingCommands } from "@langwatch/eventing";

import { platformUsageEntrySchema } from "../eventing/model-provider-platform-spend.events.ts";
import type { ModelProviderPlatformSpendPipeline } from "../eventing/model-provider-platform-spend.pipeline.ts";
import type { PlatformUsageHandOff } from "./model-provider-usage-metering.service.ts";

/** The call's hand-off, bound to the pipeline's sender once it registers; unbound, it refuses. */
export class ModelProviderPlatformSpendHandOffService implements PlatformUsageHandOff {
  static create(): ModelProviderPlatformSpendHandOffService {
    return new ModelProviderPlatformSpendHandOffService();
  }

  #commands: EventingCommands<ModelProviderPlatformSpendPipeline> | undefined;

  private constructor() {}

  connect(commands: EventingCommands<ModelProviderPlatformSpendPipeline>): void {
    this.#commands = commands;
  }

  /** Queues one usage under its request id; the same id queued again is one event. */
  async requestWrite({
    entry,
  }: Parameters<PlatformUsageHandOff["requestWrite"]>[0]): Promise<void> {
    const commands = this.#commands;
    if (!commands) {
      throw new Error("model_provider_platform_spend pipeline senders are not connected yet");
    }
    const parsed = platformUsageEntrySchema.parse(entry);
    await commands.requestPlatformUsageWrite.send({
      tenantId: parsed.projectId,
      occurredAt: parsed.occurredAt,
      entry: parsed,
    });
  }
}
