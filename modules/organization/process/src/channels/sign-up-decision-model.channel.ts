import type {
  InstantEvalCategoryQuestion,
  InstantEvalJudgement,
} from "@langwatch/instant-eval-judge-contract";
import type { SignUpDoor } from "@langwatch/organization-contract";

/** One sign-up's door and text, the question in the prompt's words, and its deadline's stop. */
export type SignUpDecisionModelRequest = Readonly<{
  /** Picks the rate share: a company draws on its own, apart from the sign-ups'. */
  door: SignUpDoor;
  text: string;
  question: InstantEvalCategoryQuestion;
  signal: AbortSignal;
}>;

/**
 * The decision model (ADR-223 decision 6): LangWatch's hosted Jev classifier, asked the one
 * sign-up question through instant-eval-judge's `classify`.
 */
export abstract class SignUpDecisionModelChannel {
  abstract ask(request: SignUpDecisionModelRequest): Promise<InstantEvalJudgement>;
}
