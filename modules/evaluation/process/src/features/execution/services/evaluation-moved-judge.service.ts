/**
 * A saved judge the upgrade wrote for a retired evaluator: a run without a field that evaluator
 * required is refused as it was, and one saved without a model asks the project's own.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import { EvaluatorMissingFieldError } from "@langwatch/evaluation-contract";
import {
  type EvaluatorApi,
  isLlmJudgeEvaluator,
  judgeTextOf,
  retiredEvaluatorDefinitions,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { EvaluatorConfigError } from "@langwatch/model-provider-contract";

import { unmappedFieldMessageOf } from "../../../rules/evaluation-empty-field.rules.ts";
import {
  movedJudgeReadingOf,
  unreadJudgeNamesOf,
} from "../../../rules/evaluation-moved-judge.rules.ts";
import type { RunEvaluationParams } from "./evaluation-execution.service.ts";
import type { EvaluationModelCascadeService } from "./evaluation-model-cascade.service.ts";
import {
  NO_MODEL_TO_ASK,
  PROJECT_JUDGE_FEATURE_KEY,
} from "./evaluation-retired-evaluator.service.ts";

export type EvaluationMovedJudgeDeps = Readonly<{
  evaluators: Pick<EvaluatorApi, "findRetiredTypes">;
  projectModels: Pick<EvaluationModelCascadeService, "findModelToCall">;
  editorFlag?: { isOn(projectId: string): Promise<boolean> } | undefined;
}>;

export class EvaluationMovedJudgeService {
  static create(deps: EvaluationMovedJudgeDeps): EvaluationMovedJudgeService {
    return new EvaluationMovedJudgeService(deps);
  }

  private constructor(private readonly deps: EvaluationMovedJudgeDeps) {}

  /** The run's result: skipped or refused before any judge is chosen, or what its judge says. */
  async answer({
    run,
    runEvaluation,
  }: {
    run: RunEvaluationParams;
    runEvaluation: (run: RunEvaluationParams) => Promise<SingleEvaluationResult>;
  }): Promise<SingleEvaluationResult> {
    const [skipped] = await this.findSkips(run);
    if (skipped) return skipped;
    if (!(await this.#asksProjectModel(run))) return runEvaluation(run);
    const { projectId, settings } = run;
    const featureKey = PROJECT_JUDGE_FEATURE_KEY;
    const model = await this.deps.projectModels.findModelToCall({ projectId, featureKey });
    return model ? runEvaluation({ ...run, settings: { ...settings, model } }) : NO_MODEL_TO_ASK;
  }

  /**
   * Whether a call or a guardrail runs a moved check saved without a model, as the upgrade saves
   * one that ran on the project's. An online run asks the project's model by itself.
   */
  async #asksProjectModel({
    projectId,
    evaluatorId,
    evaluatorVersion: version,
    evaluatorType,
    settings,
    monitor,
  }: RunEvaluationParams): Promise<boolean> {
    if (monitor || settings?.model || !evaluatorId) return false;
    if (!isLlmJudgeEvaluator(evaluatorType)) return false;
    const types = await this.deps.evaluators.findRetiredTypes({ projectId, evaluatorId, version });
    return types.length > 0;
  }

  /** The skipped result of a run its judge has nothing to read for; none for one to be judged. */
  async findSkips({
    projectId,
    evaluatorType,
    evaluatorId,
    evaluatorVersion,
    settings,
    data: input,
    traceMedia,
    trace,
    isGuardrail,
    guardrailDirection,
  }: RunEvaluationParams): Promise<SingleEvaluationResult[]> {
    if (!evaluatorId || !isLlmJudgeEvaluator(evaluatorType)) return [];
    const reads = { prompt: judgeTextOf(settings), data: input.data, traceMedia };
    // The evaluator's history is read only for a run that lacks something.
    const { blank, hasNoContent } = unreadJudgeNamesOf(reads);
    if (blank.length === 0 && !hasNoContent) return [];
    // With the editor off a guardrail and an online run judge what they are given, as they did.
    const guards = isGuardrail === true || guardrailDirection !== undefined;
    const isJudgedAsBefore = guards || trace !== undefined;
    if (isJudgedAsBefore && !(await this.deps.editorFlag?.isOn(projectId))) return [];
    const [retiredType] = await this.deps.evaluators.findRetiredTypes({
      projectId,
      evaluatorId,
      version: evaluatorVersion,
    });
    if (retiredType === undefined) return [];
    const [definition] = retiredEvaluatorDefinitions(retiredType);
    if (!definition) return [];
    const { requiredFields, name } = definition;
    const unmapped = input.type === "default" ? (input.unmapped ?? []) : [];
    const field = requiredFields.find((it) => blank.includes(it) && unmapped.includes(it));
    if (field) {
      const message = unmappedFieldMessageOf({ field, name });
      throw new EvaluatorConfigError(message, { meta: { evaluatorType: retiredType, field } });
    }
    const reading = movedJudgeReadingOf({ ...reads, retiredType, requiredFields });
    if (reading.kind === "missing") {
      const onTrace = trace !== undefined;
      throw new EvaluatorMissingFieldError(reading.field, name, { onTrace });
    }
    return reading.kind === "skipped" ? [reading.result] : [];
  }
}
