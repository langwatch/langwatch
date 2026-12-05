import type { ModelProviderPlatformGeneration } from "@langwatch/model-provider-contract";
import type { z } from "zod";

/** The question the sign-up screening puts to its decision model: a prompt and its answer shape. */
export type SignUpDecisionModelQuestion = Readonly<{
  system: string;
  prompt: string;
  schema: z.ZodType;
  timeoutMs: number;
}>;

/** The decision model (ADR-219 decision 6): model-provider's platform call, `signup.screening`. */
export abstract class SignUpDecisionModelChannel {
  abstract ask(question: SignUpDecisionModelQuestion): Promise<ModelProviderPlatformGeneration>;
}
