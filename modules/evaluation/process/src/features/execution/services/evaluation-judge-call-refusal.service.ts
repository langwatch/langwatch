/**
 * What an LLM judge call is answered before a model is asked: a refusal or a skip.
 * @see modules/evaluation/specs/evaluate-api-llm-judge.feature
 */
import { judgeTextOf } from "@langwatch/evaluator-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";

import type { CausedEvaluationResult } from "../../../rules/evaluation-failure-cause.rules.ts";
import { sentFieldsOf } from "../../../rules/evaluation-llm-judge-call.rules.ts";
import { hasJudgeContent } from "../../../rules/evaluation-llm-judge.rules.ts";
import { runsLangWatchEvals } from "../../../rules/instant-eval-judge-dispatch.rules.ts";

type EvaluationJudgeCallRefusalDeps = Readonly<{
  models: Pick<ModelProviderApi, "assertEvaluatorModelEnabled">;
}>;

/** The project, the evaluator type, and the settings that name the judge's model. */
export type NamedJudgeModel = Readonly<{
  projectId: string;
  evaluatorType: string;
  settings: Record<string, unknown> | undefined;
}>;

/** Whether a call holds anything to judge. */
type JudgeCallCheck =
  | Readonly<{ kind: "judgeable" }>
  | Readonly<{ kind: "skip"; result: CausedEvaluationResult }>;

export class EvaluationJudgeCallRefusalService {
  static create(deps: EvaluationJudgeCallRefusalDeps): EvaluationJudgeCallRefusalService {
    return new EvaluationJudgeCallRefusalService(deps);
  }

  private constructor(private readonly deps: EvaluationJudgeCallRefusalDeps) {}

  /** Refuses a model the project did not enable, before it is asked; naming none is fine. */
  async assertModelEnabled({ projectId, evaluatorType, settings }: NamedJudgeModel): Promise<void> {
    const model = settings?.model;
    if (typeof model !== "string" || !model) return;
    // Whether LangWatch Evals answers this type decides what a refusal may suggest instead.
    await this.deps.models.assertEvaluatorModelEnabled({
      projectId,
      model,
      runsLangWatchEvals: runsLangWatchEvals(evaluatorType),
    });
  }

  /**
   * Skips a call whose input, output, contexts and the conversation the judge's text names are
   * empty, whatever else was sent. With judgesPlaceholders the other fields are content too.
   */
  checkCall({
    settings,
    data,
  }: Pick<NamedJudgeModel, "settings"> &
    Readonly<{
      data: Readonly<{ data: Record<string, unknown>; judgesPlaceholders?: true }>;
    }>): JudgeCallCheck {
    const sent = sentFieldsOf(data.data);
    const prompt = judgeTextOf(settings);
    if (data.judgesPlaceholders || hasJudgeContent({ prompt, data: sent })) {
      return { kind: "judgeable" };
    }
    const reason = "evaluator_missing_field";
    return {
      kind: "skip",
      result: { status: "skipped", details: "No content to evaluate", reason },
    };
  }
}
