import type { ModelProviderPlatformGeneration } from "@langwatch/model-provider-contract";

import {
  SignUpDecisionModelChannel,
  type SignUpDecisionModelQuestion,
} from "../sign-up-decision-model.channel.ts";

/** Records each question and answers with the scripted reply; unscripted, it is unsure. */
export class MemorySignUpDecisionModelChannel extends SignUpDecisionModelChannel {
  readonly asked: SignUpDecisionModelQuestion[] = [];
  reply: (question: SignUpDecisionModelQuestion) => Promise<ModelProviderPlatformGeneration> =
    async () => ({
      outcome: "answered",
      object: { decision: "unsure", reason: "not_enough_evidence" },
      model: "memory",
    });

  private constructor() {
    super();
  }

  static create(): MemorySignUpDecisionModelChannel {
    return new MemorySignUpDecisionModelChannel();
  }

  ask(question: SignUpDecisionModelQuestion): Promise<ModelProviderPlatformGeneration> {
    this.asked.push(question);
    return this.reply(question);
  }
}
