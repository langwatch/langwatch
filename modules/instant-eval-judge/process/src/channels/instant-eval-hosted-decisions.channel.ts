/**
 * The router's hosted Decisions leg: OpenAI's Decisions API on LangWatch's key, or a System One
 * model through the gateway, over the own decision model channel's wire. It skips, never throws,
 * for a provider failure.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import type { InstantEvalQuestion } from "@langwatch/instant-eval-judge-contract";
import { Secret } from "@langwatch/secrets";

import type { InstantEvalDecisionModelAnswer } from "./instant-eval-decision-model.channel.ts";

/** LangWatch's Decisions API key for the router; unset, `OPENAI_API_KEY`. LangWatch Cloud only. */
export const hostedDecisionsApiKey = Secret.load("INSTANT_EVAL_DECISIONS_API_KEY", {
  optional: true,
});

export interface InstantEvalHostedDecisionsRequest {
  readonly text: string;
  readonly questions: readonly InstantEvalQuestion[];
  /** The provider's model id, from the route table; there is no default. */
  readonly model: string;
  /** Sent in the System One shape to the gateway's `/v1/systemone`; absent, the Decisions API. */
  readonly isSystemOne?: boolean | undefined;
  /** Ends the wait before the request goes out; absent, the call's own signal does. */
  readonly stop?: AbortSignal | undefined;
  /** Told right before the request goes out, from when the provider may charge it. */
  readonly onSent?: (() => void) | undefined;
}

export interface InstantEvalHostedDecisionsChannel {
  classify(
    request: InstantEvalHostedDecisionsRequest,
    signal?: AbortSignal,
  ): Promise<InstantEvalDecisionModelAnswer>;
}
