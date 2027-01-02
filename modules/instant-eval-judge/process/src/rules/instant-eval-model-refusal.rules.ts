/**
 * A model that declines to judge a text, told apart from one that is down: the model answered, so
 * the same request gives the same refusal, while another model may judge the text.
 * @see specs/model-providers/instant-evals-decision-model.feature
 */

import {
  readClassifierRefusals,
  readClassifierVerdicts,
  type classifierResponseSchema,
  type InstantEvalJudgement,
  type InstantEvalQuestion,
  type InstantEvalSkipReason,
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

/** Failures another try can help with, the likeliest first. */
const RETRY_HELPS: readonly InstantEvalSkipReason[] = [
  "classifier_provider_unavailable",
  "classifier_rate_limited",
  "classifier_failed",
];

/** One reason for several questions of one call, whatever their order: refused when all were. */
export function instantEvalQuestionsReasonOf(
  reasons: readonly InstantEvalSkipReason[],
): InstantEvalSkipReason {
  const [other] = reasons.filter((reason) => reason !== "classifier_refused").toSorted();
  const retried = RETRY_HELPS.find((reason) => reasons.includes(reason));
  return retried ?? other ?? reasons[0] ?? "classifier_provider_unavailable";
}

/**
 * Of asks made side by side that all gave nothing, the one that says why: the first, but a refusal
 * gives way to an outage, since a retry can help, and never to a model that is not set up.
 */
export function findInstantEvalFailureBeside<T extends { reason: InstantEvalSkipReason }>(
  failures: readonly T[],
): T | undefined {
  const refused = failures.find(({ reason }) => reason === "classifier_refused");
  if (!refused) return failures[0];
  const weaker: readonly InstantEvalSkipReason[] = [
    "classifier_refused",
    "classifier_not_configured",
  ];
  return failures.find(({ reason }) => !weaker.includes(reason)) ?? refused;
}

/** What a leg says of refusals; the router's leg holds it. */
type InstantEvalRefusingLeg =
  | Readonly<{ outcome: "answered"; refusedIds?: readonly string[] }>
  | Readonly<{
      outcome: "failed";
      reason: InstantEvalSkipReason;
      refusedIds?: readonly string[];
    }>;

function isInstantEvalRefusedLeg(leg: InstantEvalRefusingLeg): boolean {
  return leg.outcome === "failed" && leg.reason === "classifier_refused";
}

/** Past a switched-off model, which was not asked: a refusal before it stays the reason. */
export function instantEvalFailureKeptPast<TLeg extends InstantEvalRefusingLeg>({
  last,
  off,
}: {
  last: TLeg;
  off: TLeg;
}): TLeg {
  return isInstantEvalRefusedLeg(last) ? last : off;
}

/** The questions a leg refused: those it names, or every one when it failed as refused. */
export function instantEvalRefusedIdsIn({
  questions,
  leg,
}: {
  questions: readonly InstantEvalQuestion[];
  leg: InstantEvalRefusingLeg;
}): readonly string[] {
  const ids = questions.map(({ id }) => id);
  if (leg.refusedIds) return ids.filter((id) => leg.refusedIds?.includes(id));
  return isInstantEvalRefusedLeg(leg) ? ids : [];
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
