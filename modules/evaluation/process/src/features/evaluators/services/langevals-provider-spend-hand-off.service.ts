import type { EventingCommands } from "@langwatch/eventing";
import { gatewayProviderUsageSchema } from "@langwatch/gateway-contract";

import type { EvaluationProviderSpendPipeline } from "../../../eventing/evaluation-provider-spend.pipeline.ts";
import type { LangevalsUsageHandOff } from "./langevals-provider-spend.service.ts";

/** The call's hand-off, bound to the pipeline's sender once it registers; unbound, it refuses. */
export class LangevalsProviderSpendHandOffService implements LangevalsUsageHandOff {
  static create(): LangevalsProviderSpendHandOffService {
    return new LangevalsProviderSpendHandOffService();
  }

  #commands: EventingCommands<EvaluationProviderSpendPipeline> | undefined;

  private constructor() {}

  connect(commands: EventingCommands<EvaluationProviderSpendPipeline>): void {
    this.#commands = commands;
  }

  /** Queues one usage under its request id; the same id queued again is one event. */
  async requestWrite({
    entry,
  }: Parameters<LangevalsUsageHandOff["requestWrite"]>[0]): Promise<void> {
    const commands = this.#commands;
    if (!commands) {
      throw new Error("evaluation_provider_spend pipeline senders are not connected yet");
    }
    const parsed = gatewayProviderUsageSchema.parse(entry);
    await commands.requestEvaluationUsageWrite.send({
      tenantId: parsed.projectId,
      occurredAt: parsed.occurredAt,
      entry: parsed,
    });
  }
}
