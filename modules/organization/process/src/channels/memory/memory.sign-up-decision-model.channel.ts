import {
  instantEvalSkipped,
  type InstantEvalJudgement,
} from "@langwatch/instant-eval-judge-contract";

import {
  SignUpDecisionModelChannel,
  type SignUpDecisionModelRequest,
} from "../sign-up-decision-model.channel.ts";

/** Records each request and answers with the scripted reply; unscripted, it holds no key. */
export class MemorySignUpDecisionModelChannel extends SignUpDecisionModelChannel {
  readonly asked: SignUpDecisionModelRequest[] = [];
  reply: (request: SignUpDecisionModelRequest) => Promise<InstantEvalJudgement> = async () =>
    instantEvalSkipped("classifier_not_configured");

  private constructor() {
    super();
  }

  static create(): MemorySignUpDecisionModelChannel {
    return new MemorySignUpDecisionModelChannel();
  }

  ask(request: SignUpDecisionModelRequest): Promise<InstantEvalJudgement> {
    this.asked.push(request);
    return this.reply(request);
  }
}
