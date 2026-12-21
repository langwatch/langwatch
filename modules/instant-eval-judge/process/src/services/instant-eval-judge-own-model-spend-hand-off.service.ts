import type { EventingCommands } from "@langwatch/eventing";

import { ownModelUsageEntrySchema } from "../eventing/instant-eval-judge-own-model-spend.events.ts";
import type { InstantEvalJudgeOwnModelSpendPipeline } from "../eventing/instant-eval-judge-own-model-spend.pipeline.ts";
import type { OwnModelUsageHandOff } from "./instant-eval-judge-own-model-usage.service.ts";

/** The call's hand-off, bound to the pipeline's sender once it registers; unbound, it refuses. */
export class InstantEvalJudgeOwnModelSpendHandOffService implements OwnModelUsageHandOff {
  static create(): InstantEvalJudgeOwnModelSpendHandOffService {
    return new InstantEvalJudgeOwnModelSpendHandOffService();
  }

  #commands: EventingCommands<InstantEvalJudgeOwnModelSpendPipeline> | undefined;

  private constructor() {}

  connect(commands: EventingCommands<InstantEvalJudgeOwnModelSpendPipeline>): void {
    this.#commands = commands;
  }

  /** Queues one usage under its request id; the same id queued again is one event. */
  async requestWrite({
    entry,
  }: Parameters<OwnModelUsageHandOff["requestWrite"]>[0]): Promise<void> {
    const commands = this.#commands;
    if (!commands) {
      throw new Error("instant_eval_judge_own_model_spend pipeline senders are not connected yet");
    }
    const parsed = ownModelUsageEntrySchema.parse(entry);
    await commands.requestOwnModelUsageWrite.send({
      tenantId: parsed.projectId,
      occurredAt: parsed.occurredAt,
      entry: parsed,
    });
  }
}
