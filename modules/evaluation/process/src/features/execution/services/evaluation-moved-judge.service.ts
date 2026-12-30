/**
 * A saved judge the upgrade wrote for a retired evaluator: a run without a field that evaluator
 * required is refused as it was, before any model is asked.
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

import {
  movedJudgeReadingOf,
  unreadJudgeNamesOf,
} from "../../../rules/evaluation-moved-judge.rules.ts";
import type { RunEvaluationParams } from "./evaluation-execution.service.ts";

export type EvaluationMovedJudgeDeps = Readonly<{
  evaluators: Pick<EvaluatorApi, "findRetiredTypes">;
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
    return skipped ?? runEvaluation(run);
  }

  /** The skipped result of a run its judge has nothing to read for; none for one to be judged. */
  async findSkips({
    projectId,
    evaluatorType,
    evaluatorId,
    evaluatorVersion,
    settings,
    data: { data },
    traceMedia,
    trace,
    isGuardrail,
    guardrailDirection,
  }: RunEvaluationParams): Promise<SingleEvaluationResult[]> {
    if (!evaluatorId || !isLlmJudgeEvaluator(evaluatorType)) return [];
    const reads = { prompt: judgeTextOf(settings), data, traceMedia };
    // The evaluator's history is read only for a run that lacks something.
    const { blank, hasNoContent } = unreadJudgeNamesOf(reads);
    if (blank.length === 0 && !hasNoContent) return [];
    const [retiredType] = await this.deps.evaluators.findRetiredTypes({
      projectId,
      evaluatorId,
      version: evaluatorVersion,
    });
    if (retiredType === undefined) return [];
    // With the editor off a guardrail judges what it is sent, so it blocks no more than it did.
    const guards = isGuardrail === true || guardrailDirection !== undefined;
    if (guards && !(await this.deps.editorFlag?.isOn(projectId))) return [];
    const [definition] = retiredEvaluatorDefinitions(retiredType);
    if (!definition) return [];
    const { requiredFields } = definition;
    const reading = movedJudgeReadingOf({ ...reads, retiredType, requiredFields });
    if (reading.kind === "missing") {
      const onTrace = trace !== undefined;
      throw new EvaluatorMissingFieldError(reading.field, definition.name, { onTrace });
    }
    return reading.kind === "skipped" ? [reading.result] : [];
  }
}
