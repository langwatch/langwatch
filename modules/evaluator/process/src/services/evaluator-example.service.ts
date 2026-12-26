/**
 * The corrected results a judge learns from, kept on its engine: adding or removing one appends
 * an evaluator version (ADR-283).
 * @see modules/evaluator/specs/evaluator-judge-examples.feature
 */
import {
  EvaluatorExamplesFullError,
  EvaluatorExamplesUnavailableError,
  EvaluatorNotFoundError,
  evaluatorWriteAuthorOf,
  isJudgeAnswer,
  isJudgeEngine,
  JUDGE_EXAMPLES_MAX,
  judgeAnswersOf,
  judgeExamplesOf,
  judgeSettingsOfConfig,
  readEvaluatorEngine,
  type Evaluator,
  type EvaluatorCaller,
  type EvaluatorJudgeEngine,
  type JudgeExample,
  type JudgeExamplesHeld,
} from "@langwatch/evaluator-contract";
import { isDecisionModelId } from "@langwatch/model-provider-contract";

import type { EvaluatorRepository } from "../repositories/evaluator.repository.ts";
import { keptExampleOf } from "../rules/evaluator-example.rules.ts";
import { withFreshRead } from "../rules/evaluator-stale-read.rules.ts";
import type { EvaluatorEngineService } from "./evaluator-engine.service.ts";

type ExampleTarget = { projectId: string; evaluatorId: string; caller: EvaluatorCaller };
type ExampleChange = {
  target: ExampleTarget;
  commitMessage: string;
  change: (judge: EvaluatorJudgeEngine, evaluator: Evaluator) => JudgeExample[];
};

export class EvaluatorExampleService {
  private constructor(
    private readonly deps: Readonly<{
      repository: Pick<EvaluatorRepository, "findById" | "update" | "findVersion">;
      engines: Pick<EvaluatorEngineService, "isRecording">;
    }>,
  ) {}

  static create(deps: EvaluatorExampleService["deps"]): EvaluatorExampleService {
    return new EvaluatorExampleService(deps);
  }

  /** Adds the example, or replaces the one made from the same correction; newest last. */
  add({
    example,
    ...target
  }: ExampleTarget & { example: JudgeExample }): Promise<JudgeExamplesHeld> {
    return this.change({
      target,
      commitMessage: "Added 1 example from a review",
      change: (judge, { id: evaluatorId, config }) => {
        const { resultType } = judge;
        const settings = judgeSettingsOfConfig({ resultType, config });
        const answers = judgeAnswersOf({ resultType, settings });
        if (!isJudgeAnswer({ expected: example.expected, resultType, answers })) {
          throw new EvaluatorExamplesUnavailableError(evaluatorId);
        }
        const others = judgeExamplesOf(judge).filter(
          ({ annotationId }) => annotationId !== example.annotationId,
        );
        if (others.length >= JUDGE_EXAMPLES_MAX) {
          throw new EvaluatorExamplesFullError({ evaluatorId, max: JUDGE_EXAMPLES_MAX });
        }
        return [...others, keptExampleOf(example)];
      },
    });
  }

  remove({
    annotationId,
    ...target
  }: ExampleTarget & { annotationId: string }): Promise<JudgeExamplesHeld> {
    return this.change({
      target,
      commitMessage: "Removed 1 example",
      change: (judge) =>
        judgeExamplesOf(judge).filter((example) => example.annotationId !== annotationId),
    });
  }

  private async change(input: ExampleChange): Promise<JudgeExamplesHeld> {
    const { projectId, evaluatorId } = input.target;
    if (!(await this.deps.engines.isRecording(projectId))) {
      throw new EvaluatorExamplesUnavailableError(evaluatorId);
    }
    return withFreshRead(() => this.changeOnce(input));
  }

  private async changeOnce({
    target: { projectId, evaluatorId, caller },
    commitMessage,
    change,
  }: ExampleChange): Promise<JudgeExamplesHeld> {
    const read = await this.deps.repository.findById({ id: evaluatorId, projectId });
    if (!read) throw new EvaluatorNotFoundError(evaluatorId);
    const { type, config, engine } = read;
    const judge = readEvaluatorEngine({ type, config, engine, isDecisionModel: isDecisionModelId });
    if (judge.kind !== "engine" || !isJudgeEngine(judge.engine)) {
      throw new EvaluatorExamplesUnavailableError(evaluatorId);
    }
    const examples = change(judge.engine, read);
    const { examples: _held, ...rest } = judge.engine;
    const { version } = await this.deps.repository.update({
      id: evaluatorId,
      projectId,
      data: {},
      engine: examples.length > 0 ? { ...rest, examples } : rest,
      commitMessage,
      author: evaluatorWriteAuthorOf(caller),
      onRead: { config, engine: engine ?? null },
    });
    return typeof version === "number"
      ? { examples, version }
      : this.heldByLatest({ projectId, evaluatorId, examples });
  }

  /** After a write that changed nothing: the latest version and the examples it holds. */
  private async heldByLatest({
    projectId,
    evaluatorId,
    examples,
  }: {
    projectId: string;
    evaluatorId: string;
    examples: JudgeExample[];
  }): Promise<JudgeExamplesHeld> {
    const latest = await this.deps.repository.findVersion({ projectId, evaluatorId });
    if (!latest) return { examples, version: null };
    return { examples: judgeExamplesOf(latest.engine), version: latest.version };
  }
}
