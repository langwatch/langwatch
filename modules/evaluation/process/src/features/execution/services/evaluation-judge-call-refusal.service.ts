/**
 * What an LLM judge call is answered before a model is asked: a refusal or a skip.
 * @see modules/evaluation/specs/evaluate-api-llm-judge.feature
 */
import type { ModelProviderApi } from "@langwatch/model-provider-contract";

import type { CausedEvaluationResult } from "../../../rules/evaluation-failure-cause.rules.ts";
import { sentFieldsOf } from "../../../rules/evaluation-llm-judge-call.rules.ts";
import { hasJudgeContent } from "../../../rules/evaluation-llm-judge.rules.ts";

type EvaluationJudgeCallRefusalDeps = Readonly<{
  models: Pick<ModelProviderApi, "assertEvaluatorModelEnabled">;
}>;

/** The project and the settings that name the judge's model. */
export type NamedJudgeModel = Readonly<{
  projectId: string;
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
  async assertModelEnabled({ projectId, settings }: NamedJudgeModel): Promise<void> {
    const model = settings?.model;
    if (typeof model !== "string" || !model) return;
    await this.deps.models.assertEvaluatorModelEnabled({ projectId, model });
  }

  /**
   * Throws the refusal of a model the project did not enable, and skips a call whose input,
   * output, contexts and the conversation the prompt names are empty, whatever else was sent.
   * With judgesPlaceholders the other fields are content too.
   */
  async checkCall({
    data,
    ...named
  }: NamedJudgeModel &
    Readonly<{
      data: Readonly<{ data: Record<string, unknown>; judgesPlaceholders?: true }>;
    }>): Promise<JudgeCallCheck> {
    await this.assertModelEnabled(named);
    const { settings } = named;
    const prompt = typeof settings?.prompt === "string" ? settings.prompt : "";
    const sent = sentFieldsOf(data.data);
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
