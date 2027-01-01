/**
 * A metered judge call's admission, or the refusal it returns rather than throws (ADR-174
 * decisions 8, 15).
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import {
  type InstantEvalJudgeAnswer,
  type InstantEvalJudgement,
  type InstantEvalJudgeRefusalCode,
  instantEvalSkipped,
} from "@langwatch/instant-eval-judge-contract";

import type { InstantEvalJudgePosted } from "../repositories/instant-eval-judge-hold.repository.ts";

export type InstantEvalJudgeRefusal = Extract<InstantEvalJudgeAnswer, { outcome: "refused" }>;

export function instantEvalJudgeRefusalOf({
  code,
  message,
  monthlyMaximumUsd,
}: {
  code: InstantEvalJudgeRefusalCode;
  message: string;
  monthlyMaximumUsd?: number | undefined;
}): InstantEvalJudgeRefusal {
  const maximum = monthlyMaximumUsd === undefined ? {} : { monthlyMaximumUsd };
  return { outcome: "refused", code, message, ...maximum };
}

/** The skip an unmetered classify answers with, marked where asking again can cure the refusal. */
export function instantEvalRefusalSkipOf({ code }: InstantEvalJudgeRefusal): InstantEvalJudgement {
  const isUnsent =
    code === "instant_eval_hosted_unreadable" || code === "instant_eval_project_unknown";
  return isUnsent
    ? { ...instantEvalSkipped("classifier_provider_unavailable"), isUnsent }
    : instantEvalSkipped("classifier_not_configured");
}

/**
 * A call that may go on, under the organization its project belongs to, or its refusal. A capped
 * organization's admission carries what it has spent, which its call holds against.
 */
export type InstantEvalJudgeAdmission =
  | Readonly<{
      outcome: "admitted";
      organizationId: string;
      spentNanoUsd?: bigint;
      /** The posted total read before the spend, which a capped call's holds count from. */
      posted?: InstantEvalJudgePosted | undefined;
      /** The monthly maximum staff set, which the spend is this month's under. */
      monthlyMaximumNanoUsd?: bigint | undefined;
      /** The organization is kept on the hosted classifier, so the call may not be routed. */
      isClassifierOnly?: true;
    }>
  | InstantEvalJudgeRefusal;
