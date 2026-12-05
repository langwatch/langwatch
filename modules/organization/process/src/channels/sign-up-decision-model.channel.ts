import type { InstantEvalJudgement } from "@langwatch/instant-eval-judge-contract";

/** One sign-up's text for the decision model, and the stop its 2-second deadline pulls. */
export type SignUpDecisionModelRequest = Readonly<{ text: string; signal: AbortSignal }>;

/**
 * The decision model (ADR-223 decision 6): LangWatch's hosted Jev classifier, asked the one
 * sign-up question through instant-eval-judge's `classify`.
 */
export abstract class SignUpDecisionModelChannel {
  abstract ask(request: SignUpDecisionModelRequest): Promise<InstantEvalJudgement>;
}
