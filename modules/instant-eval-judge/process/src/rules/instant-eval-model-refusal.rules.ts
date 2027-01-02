/**
 * A model that declines to judge a text, told apart from one that is down: the model answered, so
 * asking it again gives the same refusal, while another model may judge the text.
 * @see specs/model-providers/instant-evals-decision-model.feature
 */

import {
  readClassifierRefusals,
  readClassifierVerdicts,
  type classifierResponseSchema,
  type InstantEvalJudgement,
  type InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";
import { z } from "zod";

/** The one line every refusal logs, whichever model and wire, so refusals can be counted. */
export const INSTANT_EVAL_REFUSAL_LOG = "Instant Evals model refused to judge a text";

/** The verdicts one answer holds and the questions it refused; a skip when it holds no verdict. */
export function instantEvalAnsweredFieldsOf({
  questions,
  response,
}: {
  questions: readonly InstantEvalQuestion[];
  response: z.infer<typeof classifierResponseSchema>;
}): Pick<InstantEvalJudgement, "verdicts" | "skippedReason" | "refusedQuestionIds"> {
  const verdicts = readClassifierVerdicts({ questions, response });
  const refusedQuestionIds = readClassifierRefusals({ questions, response });
  if (refusedQuestionIds.length === 0) return { verdicts };
  return {
    verdicts,
    refusedQuestionIds,
    ...(verdicts.length === 0 ? { skippedReason: "classifier_refused" } : {}),
  };
}

const contentFilterSchema = z.object({ error: z.object({ code: z.literal("content_filter") }) });

/** A provider's content filter in the model's place. Only the code is read, never the message. */
export function isContentFilterRefusal({
  status,
  body,
}: {
  status: number;
  body: unknown;
}): boolean {
  return status === 400 && contentFilterSchema.validate(body);
}
