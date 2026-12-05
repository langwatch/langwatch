import type {
  InstantEvalJudgeApi,
  InstantEvalJudgement,
} from "@langwatch/instant-eval-judge-contract";
import { SIGN_UP_DECISION_QUESTION } from "@langwatch/organization-contract";

import {
  SignUpDecisionModelChannel,
  type SignUpDecisionModelRequest,
} from "../sign-up-decision-model.channel.ts";

/** Sign-ups draw on their own share of the classifier's rate, never on a customer project's. */
export const SIGN_UP_SCREENING_RATE_KEY = "platform:signup.screening";

/**
 * Asks instant-eval-judge, which owns `JEV_API_KEY`; bound rather than a peer (§5). Its sends
 * never count toward the classifier's breaker, so a sign-up flood cannot stop customers' evals.
 */
export class HttpSignUpDecisionModelChannel extends SignUpDecisionModelChannel {
  static create({
    judge,
  }: {
    judge: Pick<InstantEvalJudgeApi, "classify">;
  }): HttpSignUpDecisionModelChannel {
    return new HttpSignUpDecisionModelChannel(judge);
  }

  private constructor(private readonly judge: Pick<InstantEvalJudgeApi, "classify">) {
    super();
  }

  ask({ text, signal }: SignUpDecisionModelRequest): Promise<InstantEvalJudgement> {
    return this.judge.classify({
      projectId: SIGN_UP_SCREENING_RATE_KEY,
      text,
      questions: [SIGN_UP_DECISION_QUESTION],
      signal,
      countsTowardBreaker: false,
    });
  }
}
