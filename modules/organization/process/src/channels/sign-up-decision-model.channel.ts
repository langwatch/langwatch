import type {
  InstantEvalCategoryQuestion,
  InstantEvalJudgement,
} from "@langwatch/instant-eval-judge-contract";
import type { SignUpDoor, SignUpScreeningGatewayKeyState } from "@langwatch/organization-contract";
import { Secret } from "@langwatch/secrets";

import type { SignUpScreeningSubject } from "../rules/sign-up-screening-gateway.rules.ts";
import type { SignUpScreeningGatewayTrace } from "../rules/sign-up-screening-trace.rules.ts";

/** The AI gateway key sign-ups are asked on (ADR-223): minted by an operator, never in code. */
export const signUpScreeningGatewayKey = Secret.load("SIGN_UP_SCREENING_GATEWAY_KEY", {
  optional: true,
});
/** The key companies created or renamed are asked on, with its own rate limit and budget. */
export const signUpCompanyScreeningGatewayKey = Secret.load(
  "SIGN_UP_COMPANY_SCREENING_GATEWAY_KEY",
  { optional: true },
);

/** One sign-up's door and text, the question in the prompt's words, and its deadline's stop. */
export type SignUpDecisionModelRequest = Readonly<{
  /** Picks the key: a company is asked on its own, apart from the sign-ups'. */
  door: SignUpDoor;
  text: string;
  question: InstantEvalCategoryQuestion;
  signal: AbortSignal;
  /** The screening's trace for the gateway to join, and its ids-only metadata. */
  gatewayTrace: SignUpScreeningGatewayTrace;
}>;

/**
 * The decision model (ADR-223 decision 6): Claude on Bedrock EU, asked the one sign-up question
 * as a forced tool call, sent through our own AI gateway on the screening keys.
 */
export abstract class SignUpDecisionModelChannel {
  abstract ask(request: SignUpDecisionModelRequest): Promise<InstantEvalJudgement>;
  /** Whether this deployment holds the gateway key that subject is asked on. */
  abstract hasKeyFor(subject: SignUpScreeningSubject): boolean;
  /** What the gateway says of that subject's key; never throws and never answers the key. */
  abstract checkKey(subject: SignUpScreeningSubject): Promise<SignUpScreeningGatewayKeyState>;
}
