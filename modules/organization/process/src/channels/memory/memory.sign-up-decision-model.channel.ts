import {
  instantEvalSkipped,
  type InstantEvalJudgement,
} from "@langwatch/instant-eval-judge-contract";
import type { SignUpScreeningGatewayKeyState } from "@langwatch/organization-contract";

import {
  signUpScreeningSubjectOf,
  type SignUpScreeningSubject,
} from "../../rules/sign-up-screening-gateway.rules.ts";
import {
  SignUpDecisionModelChannel,
  type SignUpDecisionModelRequest,
} from "../sign-up-decision-model.channel.ts";

/** Records each request and answers with the scripted reply; unscripted, it holds no key. */
export class MemorySignUpDecisionModelChannel extends SignUpDecisionModelChannel {
  readonly asked: SignUpDecisionModelRequest[] = [];
  reply: (request: SignUpDecisionModelRequest) => Promise<InstantEvalJudgement> = async () =>
    instantEvalSkipped("classifier_not_configured");
  /** Which gateway keys the deployment holds; both unless a suite says otherwise. */
  keys: Readonly<Record<SignUpScreeningSubject, boolean>> = { sign_ups: true, companies: true };
  /** What the gateway says of each key that is held, when the checkup asks. */
  keyStates: Readonly<Record<SignUpScreeningSubject, SignUpScreeningGatewayKeyState>> = {
    sign_ups: "valid",
    companies: "valid",
  };

  private constructor() {
    super();
  }

  static create(): MemorySignUpDecisionModelChannel {
    return new MemorySignUpDecisionModelChannel();
  }

  ask(request: SignUpDecisionModelRequest): Promise<InstantEvalJudgement> {
    if (!this.hasKeyFor(signUpScreeningSubjectOf({ door: request.door }))) {
      return Promise.resolve(instantEvalSkipped("classifier_not_configured"));
    }
    this.asked.push(request);
    return this.reply(request);
  }

  hasKeyFor(subject: SignUpScreeningSubject): boolean {
    return this.keys[subject];
  }

  checkKey(subject: SignUpScreeningSubject): Promise<SignUpScreeningGatewayKeyState> {
    return Promise.resolve(this.hasKeyFor(subject) ? this.keyStates[subject] : "not_set");
  }
}
