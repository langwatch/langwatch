/**
 * One call of the scenario judge on LangWatch Judge (preview): the judge's chat request becomes a
 * judge-leaf call and its answer the tool call the judge asked for, or a named error, never an
 * invented verdict. The caller sends no stable id, so a retried turn (timeout, 503) bills again.
 * @see modules/scenario/specs/judge-preview.feature
 */
import type {
  InstantEvalJudgeApi,
  InstantEvalJudgeRefusalCode,
  InstantEvalScenarioJudgeAnswer,
} from "@langwatch/instant-eval-judge-contract";
import {
  JudgePreviewBudgetExhaustedError,
  JudgePreviewNotAvailableError,
  JudgePreviewUnavailableError,
  isJudgePreviewStructureOnly,
  type JudgePreviewChatCompletion,
  type JudgePreviewChatInput,
} from "@langwatch/scenario-contract";
import type { Instant } from "@langwatch/time";

import {
  isJudgePreviewWaitOffered,
  judgePreviewChatCompletionOf,
  judgePreviewLeafCallOf,
  judgePreviewWaitCompletionOf,
} from "../../../rules/judge-preview-chat.rules.ts";
import {
  JUDGE_PREVIEW_HOSTED_OFF,
  JUDGE_PREVIEW_NOT_ON_CLOUD,
  JUDGE_PREVIEW_RESTRICTED,
  type JudgePreviewAvailabilityService,
} from "./judge-preview-availability.service.ts";

const PROJECT_NOT_LEARNED =
  "LangWatch Judge (preview) has not learned this project yet, so it judged nothing. Run it again in a minute.";

/** What each refusal a retry in a moment cannot cure says. */
const NOT_AVAILABLE: Record<
  Exclude<
    InstantEvalJudgeRefusalCode,
    "instant_eval_free_budget_exhausted" | "instant_eval_hosted_unreadable"
  >,
  string
> = {
  instant_eval_project_unknown: PROJECT_NOT_LEARNED,
  classifier_not_configured: JUDGE_PREVIEW_NOT_ON_CLOUD,
  instant_eval_hosted_disabled: JUDGE_PREVIEW_HOSTED_OFF,
  instant_eval_hosted_classifier_only: JUDGE_PREVIEW_RESTRICTED,
};

type JudgePreviewChatServiceDeps = Readonly<{
  judges: Pick<InstantEvalJudgeApi, "judgeScenario">;
  availability: JudgePreviewAvailabilityService;
  ids: { next(): string };
  clock: { now(): Instant };
}>;

export class JudgePreviewChatService {
  static create(deps: JudgePreviewChatServiceDeps): JudgePreviewChatService {
    return new JudgePreviewChatService(deps);
  }

  private constructor(private readonly deps: JudgePreviewChatServiceDeps) {}

  async complete({
    projectId,
    request,
    signal,
  }: JudgePreviewChatInput): Promise<JudgePreviewChatCompletion> {
    // Availability first: where the preview is off, a malformed call is the same 403 as any call.
    const availability = await this.deps.availability.availabilityFor({ projectId });
    if (!availability.isAvailable) throw new JudgePreviewNotAvailableError(availability.message);
    const call = judgePreviewLeafCallOf(request);
    const id = `chatcmpl_${this.deps.ids.next()}`;
    const createdAtSeconds = Math.floor(this.deps.clock.now().epochMilliseconds / 1000);
    if (isJudgePreviewWaitOffered(request)) {
      return judgePreviewWaitCompletionOf({ id, createdAtSeconds });
    }
    const answer = await this.deps.judges.judgeScenario({
      projectId,
      ...call,
      ...(signal ? { signal } : {}),
    });
    const judged = judgedOrThrow(answer);
    return judgePreviewChatCompletionOf({
      answer: judged,
      call,
      id,
      createdAtSeconds,
      saysWhatWasCut: await this.saysWhatWasCut({ projectId, judged, user: call.llmCall.user }),
    });
  }

  /** The flag is read only for a verdict on a cut call or a listed trace, the ones it changes. */
  private async saysWhatWasCut({
    projectId,
    judged,
    user,
  }: {
    projectId: string;
    judged: JudgedScenario;
    user: string;
  }): Promise<boolean> {
    if (judged.phase !== "verdict") return false;
    if (!judged.textFitting && !isJudgePreviewStructureOnly(user)) return false;
    return this.deps.availability.isFullTraceOn({ projectId });
  }
}

type JudgedScenario = Extract<InstantEvalScenarioJudgeAnswer, { outcome: "judged" }>;

function judgedOrThrow(answer: InstantEvalScenarioJudgeAnswer): JudgedScenario {
  if (answer.outcome === "judged") return answer;
  if (answer.outcome === "unavailable" || answer.code === "instant_eval_hosted_unreadable") {
    throw new JudgePreviewUnavailableError();
  }
  if (answer.code === "instant_eval_free_budget_exhausted") {
    throw new JudgePreviewBudgetExhaustedError(answer.message);
  }
  throw new JudgePreviewNotAvailableError(NOT_AVAILABLE[answer.code]);
}
