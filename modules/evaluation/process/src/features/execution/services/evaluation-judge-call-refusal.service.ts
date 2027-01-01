/**
 * What an LLM judge call is answered before a model is asked: a refusal or a skip.
 * @see modules/evaluation/specs/evaluate-api-llm-judge.feature
 */
import { EngineNotRealtimeError } from "@langwatch/evaluation-contract";
import { judgeTextOf } from "@langwatch/evaluator-contract";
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

/** Why a run on the agent engine is skipped while its project's editor flag is off. */
const AGENT_JUDGE_OFF: CausedEvaluationResult = {
  status: "skipped",
  details: "Agent judges are not turned on for this project",
  reason: "evaluator_cannot_run",
};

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

  /** An agent judge never holds a live request open (ADR-293), and is skipped with its flag off. */
  async checkEngine({
    kind,
    isGuardrail,
    guardrailDirection,
    isOn,
  }: Readonly<{
    kind: "llm_judge" | "agent";
    isGuardrail?: boolean | undefined;
    guardrailDirection?: string | undefined;
    isOn: () => Promise<boolean>;
  }>): Promise<JudgeCallCheck> {
    if (kind !== "agent") return { kind: "judgeable" };
    if (isGuardrail || guardrailDirection !== undefined) {
      throw new EngineNotRealtimeError({ engine: "agent" });
    }
    return (await isOn()) ? { kind: "judgeable" } : { kind: "skip", result: AGENT_JUDGE_OFF };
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
