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
import {
  type EvaluationRetiredEvaluatorService,
  NO_MODEL_TO_ASK,
} from "./evaluation-retired-evaluator.service.ts";

export type EvaluationMovedJudgeDeps = Readonly<{
  evaluators: Pick<EvaluatorApi, "findRetiredTypes">;
  retired: Pick<EvaluationRetiredEvaluatorService, "projectModelOf">;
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
    const { projectId, evaluatorId, evaluatorVersion: version, settings, monitor } = run;
    const isNamed = Boolean(settings?.model) && !run.isDefaultModel;
    if (isNamed || !evaluatorId || !isLlmJudgeEvaluator(run.evaluatorType)) {
      return runEvaluation(run);
    }
    const choice = await this.deps.retired.projectModelOf(projectId);
    // An online run asks the project's normal model by itself.
    if (monitor && choice.kind === "normal") return runEvaluation(run);
    // A judge a member wrote runs as it is; one the upgrade wrote asks what its check asked.
    const types = await this.deps.evaluators.findRetiredTypes({ projectId, evaluatorId, version });
    if (types.length === 0) return runEvaluation(run);
    if (choice.kind === "none") return NO_MODEL_TO_ASK;
    return runEvaluation({ ...run, settings: { ...settings, model: choice.model } });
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
