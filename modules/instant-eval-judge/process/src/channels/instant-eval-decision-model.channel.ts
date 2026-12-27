/**
 * An organization's own decision model, called with its own key (ADR-182 decision 8). It never
 * throws for a provider failure: each one is a skip naming its reason, so a broken key never
 * refuses a whole query and never falls back to LangWatch's classifier.
 */

import type {
  InstantEvalJudgement,
  InstantEvalMediaPart,
  InstantEvalOwnDecisionModel,
  InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";

export interface InstantEvalDecisionModelRequest {
  readonly text: string;
  readonly questions: readonly InstantEvalQuestion[];
  /** Images and audio beside the text, for a wire that carries them. */
  readonly media?: readonly InstantEvalMediaPart[] | undefined;
  readonly decisionModel: InstantEvalOwnDecisionModel;
  /** LangWatch's own key (the router's hosted leg): the provider's input tokens are kept. */
  readonly isBilledToLangWatch?: boolean;
  /** Told right before a request goes out, from when the provider may charge it. */
  readonly onSent?: (() => void) | undefined;
}

/**
 * A judgement plus, on the organization's own key, the tokens the provider billed it for, which go
 * to the spend ledger and never price it (ADR-193). `isUsageUnread`: LangWatch's own call went out
 * and no usage came back. `isRetryable`: refused with a 429 or a 5xx, so it may be sent again.
 */
export type InstantEvalDecisionModelAnswer = InstantEvalJudgement & {
  readonly providerUsage?: Readonly<{ inputTokens: number; outputTokens: number }>;
  readonly isUsageUnread?: true;
  readonly isRetryable?: true;
  /** The wait the refusal named. */
  readonly retryAfterMs?: number;
};

export interface InstantEvalDecisionModelChannel {
  classify(
    request: InstantEvalDecisionModelRequest,
    signal?: AbortSignal,
  ): Promise<InstantEvalDecisionModelAnswer>;
}
